import "reflect-metadata";
import {
  Controller,
  Module,
  Get,
  Post,
  Delete,
  Patch,
  Param,
  Headers,
  Body,
  Query,
  HttpException,
  HttpCode,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { randomUUID } from "node:crypto";
import { Catalog } from "./application/catalog";
import { Failure, check, categories } from "./domain/event";
import { Filters } from "./ports/events";
import { events, init, pool, seed } from "./adapters/postgres";
import { relay } from "./adapters/outbox";
const { isUuid } = require("@eventhub/contracts");
const catalog = new Catalog(events, randomUUID, Date.now);
type HeaderMap = Record<string, string>;
function actor(h: HeaderMap) {
  check(
    process.env.GATEWAY_SERVICE_KEY &&
      h["x-service-key"] === process.env.GATEWAY_SERVICE_KEY &&
      isUuid(h["x-account-id"]),
    "UNAUTHORIZED",
    401,
  );
  return { id: h["x-account-id"], role: h["x-account-role"] };
}
function uuid(id: string) {
  check(isUuid(id), "INVALID_ID");
  return id;
}
async function handle<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Failure)
      throw new HttpException({ code: e.code }, e.status);
    console.error("catalog failure", e instanceof Error ? e.name : "unknown");
    throw new HttpException({ code: "CATALOG_UNAVAILABLE" }, 503);
  }
}
@Controller()
class Api {
  @Get("health/ready") async ready() {
    await pool.query("SELECT 1");
    return { status: "ready" };
  }
  @Get("categories") categories() {
    return categories;
  }
  @Get("events") public(@Query() q: Filters) {
    return handle(() => events.search(q, "public"));
  }
  @Get("events/:id") detail(@Param("id") id: string) {
    return handle(() => events.get(uuid(id)));
  }
  @Get("organizer/events") mine(@Headers() h: HeaderMap, @Query() q: Filters) {
    return handle(() => catalog.list(actor(h), "mine", q));
  }
  @Get("admin/events") all(@Headers() h: HeaderMap, @Query() q: Filters) {
    return handle(() => catalog.list(actor(h), "admin", q));
  }
  @Post("events") create(
    @Headers() h: HeaderMap,
    @Body() b: Record<string, unknown>,
  ) {
    return handle(() => catalog.create(actor(h), b));
  }
  @Patch("events/:id") edit(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
    @Body() b: Record<string, unknown>,
  ) {
    return handle(() => catalog.change(actor(h), uuid(id), "edit", b));
  }
  @Post(["events/:id/:action", "admin/events/:id/:action"]) @HttpCode(200) act(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
    @Param("action") action: string,
  ) {
    return handle(() => {
      check(
        ["publish", "cancel", "approve", "suspend"].includes(action),
        "INVALID_ACTION",
      );
      return catalog.change(actor(h), uuid(id), action);
    });
  }
  @Delete("admin/events/:id") remove(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
  ) {
    return handle(() => catalog.change(actor(h), uuid(id), "remove"));
  }
}
@Module({ controllers: [Api] })
class App {}
async function start() {
  await init();
  await seed();
  void relay().catch(() => {
    console.error("Catalog relay stopped");
    process.exit(1);
  });
  const app = await NestFactory.create(App);
  await app.listen(8000, "0.0.0.0");
}
void start();
