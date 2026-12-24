import "reflect-metadata";
import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Headers,
  Body,
  Module,
  HttpCode,
  HttpException,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Accounts } from "./application/accounts";
import { Denied } from "./domain/profile";
import { identity, credentials, authReady } from "./adapters/supabase";
import { profiles, init, ready } from "./adapters/postgres";
const { isUuid } = require("@eventhub/contracts");
const accounts = new Accounts(identity, profiles);
async function handle<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Denied)
      throw new HttpException({ code: e.code }, e.status);
    throw new HttpException({ code: "ACCOUNTS_UNAVAILABLE" }, 503);
  }
}
type Input = Record<string, unknown>;
@Controller()
class Api {
  @Get("health/ready") health() {
    return handle(async () => {
      await ready();
      await authReady();
      return { status: "ready" };
    });
  }
  @Post("auth/register") register(@Body() body: Input) {
    return handle(() => credentials(true, body));
  }
  @Post("auth/login") @HttpCode(200) login(@Body() body: Input) {
    return handle(async () => {
      const session = await credentials(false, body);
      const user = await accounts.me("Bearer " + session.access_token);
      return { ...session, user };
    });
  }
  @Get("me") me(@Headers("authorization") header: string) {
    return handle(() => accounts.me(header));
  }
  @Patch("me") patch(
    @Headers("authorization") header: string,
    @Body() body: Input,
  ) {
    return handle(() => accounts.edit(header, body));
  }
  @Get("admin/users") users(@Headers("authorization") header: string) {
    return handle(() => accounts.list(header));
  }
  @Post("admin/users/:id/:action") @HttpCode(200) moderate(
    @Headers("authorization") header: string,
    @Param("id") id: string,
    @Param("action") action: string,
    @Body() body: Input,
  ) {
    if (!isUuid(id)) throw new HttpException({ code: "INVALID_ID" }, 422);
    return handle(() =>
      accounts.moderate(header, id.toLowerCase(), action, body?.role),
    );
  }
}
@Module({ controllers: [Api] })
class App {}
async function start() {
  await init();
  const app = await NestFactory.create(App);
  await app.listen(8000, "0.0.0.0");
}
void start();
