import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { redactSecrets } from "../src/result.ts";

const client = new Client({ name: "muse-call", version: "0.1.0" });
try {
  const name = z.string().min(1).parse(process.argv[2]);
  const args = z.record(z.string(), z.unknown()).parse(JSON.parse(process.argv[3] ?? "{}"));
  const env = getDefaultEnvironment();
  for (const [key, value] of Object.entries(process.env))
    if (key.startsWith("MUSE_") && value !== undefined) env[key] = value;
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../server.ts", import.meta.url))],
      env,
    }),
  );
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 310000 });
  const content = z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .parse(result.content);
  for (const item of content)
    if (item.type === "text" && item.text !== undefined) process.stdout.write(item.text + "\n");
  if (result.isError) process.exitCode = 1;
} catch (error) {
  process.stderr.write(
    redactSecrets(error instanceof Error ? error.message : "Muse CLI failed") + "\n",
  );
  process.exitCode = 1;
} finally {
  await client.close();
}
