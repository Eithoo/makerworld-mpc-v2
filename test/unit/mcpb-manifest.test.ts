import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildManifest } from "../../scripts/mcpb-manifest.js";
import { expandHome, loadConfig } from "../../src/config.js";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const server = JSON.parse(readFileSync("server.json", "utf8"));
const tools = [{ name: "search_models", description: "Search models." }];

/** What Claude Desktop does with `mcp_config.env`: defaults, then the user's values, then `${…}`. */
function resolveEnv(manifest: ReturnType<typeof buildManifest>, user: Record<string, unknown>) {
  const values: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(manifest.user_config))
    if (field.default !== undefined) values[key] = field.default;
  Object.assign(values, user);
  return Object.fromEntries(
    Object.entries(manifest.server.mcp_config.env).map(([name, value]) => [
      name,
      value.replace(/\$\{user_config\.([^}]+)\}/g, (all, key: string) =>
        key in values ? String(values[key]) : all,
      ),
    ]),
  );
}

describe("MCPB manifest", () => {
  const manifest = buildManifest(pkg, server, tools);

  it("carries the package's identity and starts the published entry point", () => {
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.name).toBe(pkg.name);
    expect(manifest.server.entry_point).toBe("server/dist/index.js");
    expect(manifest.server.mcp_config.args).toEqual([`\${__dirname}/server/dist/index.js`]);
    expect(manifest.compatibility.runtimes.node).toBe(pkg.engines.node);
  });

  it("has one setting per server.json variable; nothing is required and the token is secret", () => {
    const vars = server.packages[0].environmentVariables.map((v: { name: string }) => v.name);
    expect(Object.keys(manifest.server.mcp_config.env).sort()).toEqual([...vars].sort());
    const fields = Object.entries(manifest.user_config);
    expect(fields.filter(([, f]) => f.required)).toEqual([]);
    expect(manifest.user_config.token).toMatchObject({ sensitive: true });
    // Without a default Claude Desktop passes `${user_config.x}` literally to the server.
    for (const [key, f] of fields) expect(f.default, key).toBeDefined();
  });

  it("resolves to the server's defaults when nothing is set: no account", () => {
    const env = resolveEnv(manifest, {});
    for (const value of Object.values(env)) expect(value).not.toContain("${");
    const config = loadConfig(env);
    expect(config.token).toBeUndefined();
    expect(config.instructions).toBeUndefined();
    expect(config.requireElicitation).toBe(false);
    expect(config.requestTimeoutMs).toBe(30000);
    expect(config.downloadDir).toBe(join(homedir(), "Downloads", "makerworld"));
    expect(config.uploadDirs).toEqual([config.downloadDir]);
  });

  it("passes the user's settings through", () => {
    const config = loadConfig(
      resolveEnv(manifest, {
        token: "tok",
        instructions: "A1 mini, PLA",
        download_dir: "/tmp/models",
        require_confirmation_dialog: true,
        upload_dir: "~/models",
      }),
    );
    expect(config.uploadDirs).toEqual([join(homedir(), "models")]);
    expect(config.token).toBe("tok");
    expect(config.instructions).toBe("A1 mini, PLA");
    expect(config.downloadDir).toBe(resolve("/tmp/models"));
    expect(config.requireElicitation).toBe(true);
  });

  it("MW_UPLOAD_DIR takes several folders, separated like PATH", () => {
    const dirs = loadConfig({ MW_UPLOAD_DIR: ["~/a", "/tmp/b", " "].join(delimiter) }).uploadDirs;
    expect(dirs).toEqual([join(homedir(), "a"), resolve("/tmp/b")]);
    // Unset or left unreplaced by the host: the download folder.
    const unset = loadConfig({
      MW_UPLOAD_DIR: "$".concat("{user_config.upload_dir}"),
      MW_DOWNLOAD_DIR: "/tmp/dl",
    });
    expect(unset.uploadDirs).toEqual([resolve("/tmp/dl")]);
  });

  it("a setting the host left unreplaced is no token", () => {
    expect(loadConfig({ MAKERWORLD_TOKEN: "$".concat("{user_config.token}") }).token).toBeUndefined();
    expect(loadConfig({ MAKERWORLD_TOKEN: "  " }).token).toBeUndefined();
  });

  it("fails when server.json and the settings drift apart", () => {
    const extra = structuredClone(server);
    extra.packages[0].environmentVariables.push({ name: "MW_NEW", description: "new" });
    expect(() => buildManifest(pkg, extra, tools)).toThrow(/MW_NEW/);
    const fewer = structuredClone(server);
    fewer.packages[0].environmentVariables = fewer.packages[0].environmentVariables.filter(
      (v: { name: string }) => v.name !== "MW_DOWNLOAD_DIR",
    );
    expect(() => buildManifest(pkg, fewer, tools)).toThrow(/MW_DOWNLOAD_DIR/);
    expect(() => buildManifest({ ...pkg, version: "0.0.1" }, server, tools)).toThrow(/differ/);
  });
});

describe("expandHome", () => {
  it("resolves a leading ~ and leaves other paths alone", () => {
    expect(expandHome("~")).toBe(homedir());
    expect(expandHome("~/Downloads/x")).toBe(join(homedir(), "Downloads/x"));
    expect(expandHome("/abs/~/x")).toBe("/abs/~/x");
    expect(expandHome("~other/x")).toBe("~other/x");
    expect(expandHome("  ")).toBeUndefined();
    expect(expandHome(undefined)).toBeUndefined();
  });
});
