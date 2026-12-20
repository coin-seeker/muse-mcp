import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

const dir = z
  .string()
  .min(1)
  .transform((path) => resolve(path.replace(/^~\//, `${homedir()}/`)));
const port = z.coerce
  .number()
  .int()
  .min(1024)
  .max(65535)
  .refine((n) => ![9377, 9378, 9379, 9390, 9395, 9396, 9397].includes(n));
const dashboard = join(homedir(), ".local/share/opencode-dashboard");
const schema = z
  .object({
    MUSE_STATE_DIR: dir.default(join(homedir(), ".cache/muse-mcp")),
    MUSE_MEDIA_DIR: dir.default(join(dashboard, "muse-media")),
    MUSE_MCP_CDP_PORT: port.default(9400),
    MUSE_MCP_SUB_CDP_PORT: port.default(9401),
    MUSE_MCP_PROFILE_DIR: dir.optional(),
    MUSE_MCP_SUB_PROFILE_DIR: dir.optional(),
    MUSE_MCP_IDLE_MS: z.coerce.number().int().positive().default(600000),
    MUSE_MCP_HEADLESS: z.enum(["0", "1"]).default("1"),
    MUSE_MCP_CHROME_PATH: dir.default(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ),
    MUSE_AUTO_SWITCH_PATH: dir.default(join(dashboard, "auto-switch.json")),
  })
  .refine((v) => v.MUSE_MCP_CDP_PORT !== v.MUSE_MCP_SUB_CDP_PORT);

export function loadConfig(env: Readonly<Record<string, string | undefined>> = process.env) {
  const v = schema.parse(env);
  const stateDir = v.MUSE_STATE_DIR;
  return {
    stateDir,
    mediaDir: v.MUSE_MEDIA_DIR,
    autoSwitchPath: v.MUSE_AUTO_SWITCH_PATH,
    cdpPort: v.MUSE_MCP_CDP_PORT,
    subCdpPort: v.MUSE_MCP_SUB_CDP_PORT,
    profileDir: v.MUSE_MCP_PROFILE_DIR ?? join(stateDir, "chrome-profile"),
    subProfileDir: v.MUSE_MCP_SUB_PROFILE_DIR ?? join(stateDir, "chrome-profile-sub"),
    idleMs: v.MUSE_MCP_IDLE_MS,
    chromePath: v.MUSE_MCP_CHROME_PATH,
    headless: v.MUSE_MCP_HEADLESS === "1",
  };
}
