import "reflect-metadata";
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Query,
  Body,
  Headers,
  Module,
  Param,
  HttpException,
  HttpCode,
  Header,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { randomBytes } from "node:crypto";
type HeaderMap = Record<string, string>;
const catalog = process.env.CATALOG_URL!,
  accounts = process.env.ACCOUNTS_URL!,
  booking = process.env.BOOKING_URL!;
class Call {
  readonly trace_id = randomBytes(16).toString("hex");
  constructor(private headers: HeaderMap = {}) {}
  fail(code: string, status: number): never {
    throw new HttpException({ code, trace_id: this.trace_id }, status);
  }
  async send(
    url: string,
    path: string,
    method = "GET",
    body?: unknown,
    extra: HeaderMap = {},
  ) {
    try {
      const response = await fetch(url + path, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-Trace-Id": this.trace_id,
          ...extra,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(9000),
        redirect: "error",
      });
      const data = await response.json();
      if (!response.ok)
        this.fail(data.code || "SERVICE_ERROR", response.status);
      return data;
    } catch (e) {
      if (e instanceof HttpException) throw e;
      this.fail("SERVICE_UNAVAILABLE", 503);
    }
  }
  profile(path = "/me", method = "GET", body?: unknown) {
    return this.send(accounts, path, method, body, {
      authorization: this.headers.authorization || "",
    });
  }
  async catalog(
    path: string,
    method = "GET",
    body?: unknown,
    query: HeaderMap = {},
    role?: string,
  ) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (typeof v !== "string") this.fail("INVALID_FILTER", 422);
      params.set(k, v);
    }
    const extra: HeaderMap = {};
    if (role) {
      const user = await this.profile();
      if (user.role !== role) this.fail("FORBIDDEN", 403);
      extra["x-service-key"] = process.env.GATEWAY_SERVICE_KEY!;
      extra["x-account-id"] = user.id;
      extra["x-account-role"] = user.role;
    }
    return this.send(
      catalog,
      path + (params.size ? "?" + params : ""),
      method,
      body,
      extra,
    );
  }
  eventId(id: string) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) this.fail("INVALID_ID", 422);
    return id;
  }
  async order(path: string, method: string, body?: unknown) {
    const user = await this.profile();
    if (user.role !== "attendee") this.fail("ATTENDEE_ONLY", 403);
    return this.send(booking, path, method, body, {
      "x-account-id": user.id,
      "x-service-key": process.env.GATEWAY_SERVICE_KEY!,
      "idempotency-key": this.headers["idempotency-key"] || "",
    });
  }
}
@Controller()
class Gateway {
  @Get() info() {
    return {
      name: "EventHub",
      stage: "Booking",
      readiness: "/health/ready",
      api: "/api/v1",
    };
  }
  @Get("health/ready") async ready() {
    await Promise.all(
      [accounts, booking, catalog].map((url) =>
        new Call().send(url, "/health/ready"),
      ),
    );
    return { status: "ready" };
  }
  @Post("api/v1/auth/register") @Header("Cache-Control", "no-store") register(
    @Body() b: unknown,
  ) {
    return new Call().send(accounts, "/auth/register", "POST", b);
  }
  @Post("api/v1/auth/login")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  login(@Body() b: unknown) {
    return new Call().send(accounts, "/auth/login", "POST", b);
  }
  @Get("api/v1/me") me(@Headers() h: HeaderMap) {
    return new Call(h).profile();
  }
  @Patch("api/v1/me") edit(@Headers() h: HeaderMap, @Body() b: unknown) {
    return new Call(h).profile("/me", "PATCH", b);
  }
  @Get("api/v1/admin/users") list(@Headers() h: HeaderMap) {
    return new Call(h).profile("/admin/users");
  }
  @Post("api/v1/admin/users/:id/:action") @HttpCode(200) moderate(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
    @Param("action") action: string,
    @Body() b: unknown,
  ) {
    const call = new Call(h);
    if (
      !/^[a-f0-9-]{36}$/i.test(id) ||
      !["block", "unblock", "role"].includes(action)
    )
      call.fail("INVALID_ACTION", 422);
    return call.profile("/admin/users/" + id + "/" + action, "POST", b);
  }
  @Get("api/v1/categories") categories() {
    return new Call().catalog("/categories");
  }
  @Get("api/v1/events") search(@Query() q: HeaderMap) {
    return new Call().catalog("/events", "GET", undefined, q);
  }
  @Get("api/v1/events/:id") detail(@Param("id") id: string) {
    const c = new Call();
    return c.catalog("/events/" + c.eventId(id));
  }
  @Get("api/v1/events/:id/availability") async availability(
    @Param("id") id: string,
  ) {
    const c = new Call();
    const listing = await c.catalog("/events/" + c.eventId(id));
    const stock = await c.send(booking, "/availability/" + id);
    if (listing.revision !== stock.revision) c.fail("STOCK_SYNC_PENDING", 409);
    return stock;
  }
  @Get("api/v1/organizer/events") mine(
    @Headers() h: HeaderMap,
    @Query() q: HeaderMap,
  ) {
    return new Call(h).catalog(
      "/organizer/events",
      "GET",
      undefined,
      q,
      "organizer",
    );
  }
  @Get("api/v1/admin/events") all(
    @Headers() h: HeaderMap,
    @Query() q: HeaderMap,
  ) {
    return new Call(h).catalog(
      "/admin/events",
      "GET",
      undefined,
      q,
      "administrator",
    );
  }
  @Post("api/v1/events") createEvent(
    @Headers() h: HeaderMap,
    @Body() b: unknown,
  ) {
    return new Call(h).catalog("/events", "POST", b, {}, "organizer");
  }
  @Patch("api/v1/events/:id") editEvent(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
    @Body() b: unknown,
  ) {
    const c = new Call(h);
    return c.catalog("/events/" + c.eventId(id), "PATCH", b, {}, "organizer");
  }
  @Post("api/v1/events/:id/:action") @HttpCode(200) changeEvent(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
    @Param("action") action: string,
  ) {
    const c = new Call(h);
    if (!["publish", "cancel"].includes(action)) c.fail("INVALID_ACTION", 422);
    return c.catalog(
      "/events/" + c.eventId(id) + "/" + action,
      "POST",
      {},
      {},
      "organizer",
    );
  }
  @Post("api/v1/admin/events/:id/:action") @HttpCode(200) moderateEvent(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
    @Param("action") action: string,
  ) {
    const c = new Call(h);
    if (!["approve", "suspend"].includes(action)) c.fail("INVALID_ACTION", 422);
    return c.catalog(
      "/admin/events/" + c.eventId(id) + "/" + action,
      "POST",
      {},
      {},
      "administrator",
    );
  }
  @Delete("api/v1/admin/events/:id") removeEvent(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
  ) {
    const c = new Call(h);
    return c.catalog(
      "/admin/events/" + c.eventId(id),
      "DELETE",
      undefined,
      {},
      "administrator",
    );
  }
  @Post("api/v1/orders") create(@Headers() h: HeaderMap, @Body() b: unknown) {
    return new Call(h).order("/orders", "POST", b ?? {});
  }

  @Get("api/v1/orders/:id/history") history(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
  ) {
    const c = new Call(h);
    return c.order("/orders/" + c.eventId(id) + "/history", "GET");
  }
  @Post("api/v1/orders/:id/cancel") @HttpCode(202) cancelOrder(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
  ) {
    const c = new Call(h);
    return c.order("/orders/" + c.eventId(id) + "/cancel", "POST", {});
  }
  @Get("api/v1/orders/:id") read(
    @Headers() h: HeaderMap,
    @Param("id") id: string,
  ) {
    const call = new Call(h);
    if (!/^[a-f0-9-]{36}$/i.test(id)) call.fail("INVALID_ID", 422);
    return call.order("/orders/" + id, "GET");
  }
}
@Module({ controllers: [Gateway] })
class App {}
void NestFactory.create(App).then((app) => app.listen(8000, "0.0.0.0"));
