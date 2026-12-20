import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "muse-test-"));
  const env = {
    MUSE_STATE_DIR: join(root, "state"),
    MUSE_MEDIA_DIR: join(root, "media"),
    MUSE_AUTO_SWITCH_PATH: join(root, "auto-switch.json"),
    MUSE_MCP_CHROME_PATH: join(root, "never-launch"),
    MUSE_MCP_PROFILE_DIR: join(root, "first"),
    MUSE_MCP_SUB_PROFILE_DIR: join(root, "second"),
    MUSE_MCP_CDP_PORT: "9510",
    MUSE_MCP_SUB_CDP_PORT: "9511",
    PATH: `${root}:${process.env.PATH}`,
  };
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  return {
    root,
    [Symbol.dispose]() {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}
