import { createApp } from "./app.js";
import { compose } from "./composition.js";

async function bootstrap(): Promise<void> {
  const app = await createApp(await compose());
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000));
}

bootstrap().catch((e: unknown) => {
  console.error(`[tributax] boot abortado: ${(e as Error).message}`);
  process.exit(1);
});
