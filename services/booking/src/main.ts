import "reflect-metadata";
import { consume } from "./adapters/catalog";
import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Headers,
  Module,
  HttpCode,
  HttpException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { randomUUID } from "node:crypto";
import { reserve } from "./application/reserve";
import { Hold, Rejected } from "./domain/hold";
import { init, store, pool, expire, cancelOwn } from "./adapters/postgres";
const { isHold, isUuid } = require("@eventhub/contracts");
const ttl = Number(process.env.HOLD_TTL_SECONDS ?? 600);
function account(headers: Record<string, string>) {
  const id = headers["x-account-id"];
  if (
    !process.env.GATEWAY_SERVICE_KEY ||
    headers["x-service-key"] !== process.env.GATEWAY_SERVICE_KEY ||
    !isUuid(id)
  )
    throw new HttpException({ code: "UNAUTHORIZED" }, 401);
  return id;
}
@Controller()
class Booking {
  @Get("health/ready") async ready() {
    await pool.query("SELECT 1");
    return { status: "ready" };
  }
  @Get("availability/:id") async availability(@Param("id") id: string) {
    if (!isUuid(id)) throw new HttpException({ code: "INVALID_ID" }, 422);
    const { rows } = await pool.query(
      "SELECT revision,ticket_type_id,available FROM catalog_state JOIN quota USING(event_id) WHERE event_id=$1 AND open AND starts_at>now() ORDER BY ticket_type_id",
      [id],
    );
    return {
      revision: rows[0]?.revision ?? null,
      tariffs: rows.map(({ ticket_type_id, available }) => ({
        ticket_type_id,
        available,
      })),
    };
  }
  @Post("orders") async create(
    @Headers() headers: Record<string, string>,
    @Headers("idempotency-key") key: string,
    @Body() body: Hold,
  ) {
    if (!isUuid(key) || !isHold(body))
      throw new HttpException({ code: "INVALID_REQUEST" }, 422);
    try {
      return await reserve(
        store,
        account(headers) + ":" + key.toLowerCase(),
        body,
        ttl,
        randomUUID,
        Date.now,
      );
    } catch (e) {
      if (e instanceof Rejected)
        throw new HttpException({ code: e.code }, e.status);
      throw new ServiceUnavailableException();
    }
  }

  @Get("orders/:id") async read(
    @Headers() h: Record<string, string>,
    @Param("id") id: string,
  ) {
    if (!isUuid(id)) throw new HttpException({ code: "INVALID_ID" }, 422);
    const { rows } = await pool.query(
      "SELECT data FROM order_views WHERE id=$1 AND buyer_id=$2",
      [id, account(h)],
    );
    if (!rows.length) throw new HttpException({ code: "NOT_FOUND" }, 404);
    return rows[0].data;
  }
  @Get("orders/:id/history") async history(
    @Headers() h: Record<string, string>,
    @Param("id") id: string,
  ) {
    if (!isUuid(id)) throw new HttpException({ code: "INVALID_ID" }, 422);
    const { rows } = await pool.query(
      "SELECT e.version,e.kind,e.schema_version,e.occurred_at FROM order_events e JOIN order_views v ON e.order_id=v.id WHERE v.id=$1 AND v.buyer_id=$2 ORDER BY version",
      [id, account(h)],
    );
    if (!rows.length) throw new HttpException({ code: "NOT_FOUND" }, 404);
    return rows;
  }
  @Post("orders/:id/cancel") @HttpCode(202) async cancel(
    @Headers() h: Record<string, string>,
    @Param("id") id: string,
  ) {
    const buyer = account(h),
      key = h["idempotency-key"];
    if (!isUuid(id) || !isUuid(key))
      throw new HttpException({ code: "INVALID_REQUEST" }, 422);
    try {
      const result = await cancelOwn(
        id.toLowerCase(),
        buyer,
        key.toLowerCase(),
      );
      if (!result) throw new Rejected(409, "HOLD_EXPIRED");
      return result;
    } catch (e) {
      if (e instanceof Rejected)
        throw new HttpException({ code: e.code }, e.status);
      throw new ServiceUnavailableException();
    }
  }
}
@Module({ controllers: [Booking] })
class App {}
async function start() {
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 86400)
    throw Error("HOLD_TTL_SECONDS");
  await init();
  await consume();
  async function sweep() {
    try {
      for (let i = 0; i < 100 && (await expire()); i++) {}
    } catch {
      console.error("expiry failed");
    } finally {
      setTimeout(sweep, 500).unref();
    }
  }
  void sweep();
  const app = await NestFactory.create(App);
  await app.listen(8000, "0.0.0.0");
}
void start();
