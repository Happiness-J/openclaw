import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
const { FROM, TO, MODE } = process.env, DRY = process.platform !== "win32";
const HOME = os.homedir(), STATE = path.join(HOME, ".openclaw"), OUT = path.join(HOME, "c265-out"), PORT = 18789;
const PREFIX = DRY ? path.join(HOME, "npm") : path.join(process.env.APPDATA, "npm");
const ROOT = path.join(PREFIX, DRY ? "lib" : "", "node_modules", "openclaw");
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(PREFIX, { recursive: true });
fs.writeFileSync(path.join(HOME, ".npmrc"), `prefix=${PREFIX}\n`);
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!/^(CI|GITHUB_|RUNNER_|ACTIONS_|NODE_OPTIONS|npm_|FROM$|TO$|MODE$)/i.test(k)) env[k] = v;
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path");
env[pathKey] = (DRY ? path.join(PREFIX, "bin") : PREFIX) + path.delimiter + env[pathKey];
const t0 = Date.now(), log = (...a) => console.log(`C265 ${((Date.now() - t0) / 1000).toFixed(0)}s ${MODE} ${FROM}`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, ms = 300000) => new Promise((done) => { let out = "", err = "", ended = false; const c = spawn(cmd, args, { env, windowsHide: true, shell: cmd === "npm" && !DRY, stdio: ["ignore", "pipe", "pipe"] }); c.stdout.setEncoding("utf8").on("data", (d) => (out += d)); c.stderr.setEncoding("utf8").on("data", (d) => (err += d)); const end = (rc) => { if (!ended) { ended = true; clearTimeout(t); done({ rc, out, err }); } }; const t = setTimeout(() => { c.kill(); end("timeout"); }, ms); c.on("error", (e) => end(String(e.code))); c.on("exit", (code, sig) => setTimeout(() => end(code ?? sig), 500)); });
const oc = (args, ms) => run(process.execPath, [path.join(ROOT, "openclaw.mjs"), ...args], ms);
const keep = async (name, p) => { const r = await p; fs.writeFileSync(path.join(OUT, name + ".txt"), `rc=${r.rc}\n--- stdout\n${r.out}\n--- stderr\n${r.err}`); return r; };
const tail = (s, n = 1500) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replaceAll(HOME, "~").slice(-n);
const ready = () => new Promise((r) => { const q = http.get({ host: "127.0.0.1", port: PORT, path: "/readyz", timeout: 2000 }, (x) => { x.resume(); r(x.statusCode === 200); }); q.on("error", () => r(false)); q.on("timeout", () => { q.destroy(); r(false); }); });
const waitReady = async (label, s) => { const a = Date.now(); while (Date.now() - a < s * 1000) { if (await ready()) { log(label, "READY after", Math.round((Date.now() - a) / 1000), "s"); return true; } await sleep(1000); } log(label, "NOT READY in", s, "s"); return false; };
const fail = (why) => { log("SETUP-FAIL", why); process.exit(20); };
const ver = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version; } catch (e) { return String(e.code); } };
const cfgHash = () => crypto.createHash("sha256").update(fs.readFileSync(path.join(STATE, "openclaw.json"))).digest("hex").slice(0, 12);
const cfg = () => { const c = JSON.parse(fs.readFileSync(path.join(STATE, "openclaw.json"), "utf8")); return { bind: c.gateway?.bind, port: c.gateway?.port, auth: c.gateway?.auth?.token === "c265-test", model: c.agents?.defaults?.model, mock: !!c.models?.providers?.mock, hash: cfgHash() }; };
const ps = async (s) => (await run("powershell.exe", ["-NoProfile", "-Command", s], 60000)).out.trim();
const task = async () => DRY ? "n/a" : (await ps("Get-ScheduledTask | Where-Object TaskName -like '*OpenClaw*' | ForEach-Object { \"$($_.TaskName) state=$($_.State) enabled=$($_.Settings.Enabled) logon=$($_.Principal.LogonType) level=$($_.Principal.RunLevel)\" }")) || "NONE";
const startup = () => { try { return fs.readdirSync(path.join(process.env.APPDATA, "Microsoft/Windows/Start Menu/Programs/Startup")).filter((x) => /openclaw/i.test(x)); } catch { return []; } };
let adminFlag = [];
const call = (method, params, ms) => oc(["gateway", "call", method, ...adminFlag, "--params", JSON.stringify(params), "--timeout", String(ms), "--json"], ms + 60000);
const chat = async (label) => { const r = await keep("chat-" + label, call("chat.history", { sessionKey: "agent:main:main", limit: 20 }, 60000)); log(label, "chat rc=" + r.rc, "question=" + /kettle question/.test(r.out), "answer=" + /C265_ANSWER/.test(r.out)); return /C265_ANSWER/.test(r.out); };
const redact = (s) => s.replaceAll(HOME, "~").replaceAll(HOME.replaceAll("\\", "\\\\"), "~");
const status = async (label) => { const r = await keep("update-status-" + label, oc(["update", "status", "--json"], 180000)); let j; try { j = JSON.parse(r.out.slice(r.out.indexOf("{"))); } catch {} log(label, "update status rc=" + r.rc, "LASTRUN", redact(JSON.stringify(j?.lastRun ?? null)).slice(0, 5000)); };
const state = async (label) => { log(label, "STATE version=" + ver(), "ready=" + (await ready()), "task=" + (await task()), "startup=" + JSON.stringify(startup()), "config=" + JSON.stringify(cfg())); const h = await keep("gateway-status-" + label, oc(["gateway", "status", "--deep", "--json"], 180000)); log(label, "gateway status rc=" + h.rc, "loaded/kind", (h.out.match(/"(label|loaded|kind|loadedText|status)": [^\n]*/g) ?? []).slice(0, 12).join(" ")); await chat(label); };
const gwlog = (label) => { const dirs = [path.join(os.tmpdir(), "openclaw"), path.join(STATE, "logs")]; const hits = []; for (const d of dirs) { try { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (!fs.statSync(p).isFile()) continue; const text = fs.readFileSync(p, "utf8"); fs.copyFileSync(p, path.join(OUT, `gw-${label}-${f.replace(/[^\w.-]/g, "_")}`)); for (const l of text.split("\n")) if (/Scheduled Task, and updates|update\.run|handoff/i.test(l)) hits.push(redact(l).slice(0, 1200)); } } catch {} } log(label, "GATEWAY LOG hits=" + hits.length); hits.slice(-6).forEach((x) => console.log("   log: " + x)); };
const watch = () => { let down = 0, longest = 0, start = 0, stop = false; const p = (async () => { while (!stop) { if (await ready()) { if (start) { longest = Math.max(longest, Date.now() - start); start = 0; } } else { down++; start ||= Date.now(); } await sleep(1000); } if (start) longest = Math.max(longest, Date.now() - start); return { probesDown: down, longestOutageS: Math.round(longest / 1000) }; })(); return () => { stop = true; return p; }; };

http.createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { let j = {}; try { j = JSON.parse(b); } catch {} const base = { id: "c265", created: 1, model: "m1" }; const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
  if (!j.stream) { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "C265_ANSWER" }, finish_reason: "stop" }], usage })); return; }
  r.writeHead(200, { "content-type": "text/event-stream" }); for (const c of [{ delta: { role: "assistant", content: "C265_ANSWER" }, finish_reason: null }, { delta: {}, finish_reason: "stop" }]) r.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, ...c }] })}\n\n`); r.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [], usage })}\n\n`); r.end("data: [DONE]\n\n"); }); }).listen(28791, "127.0.0.1").unref();

log("node", process.version, os.release(), "prefix ok");
let r = await keep("npm-install", run("npm", ["install", "-g", `openclaw@${FROM}`, "--no-audit", "--no-fund"], 1200000)); log("install rc=" + r.rc, "version=" + ver()); if (ver() !== FROM) { console.log(tail(r.err)); fail("install"); }
fs.mkdirSync(path.join(HOME, "ws"), { recursive: true }); fs.mkdirSync(STATE, { recursive: true });
fs.writeFileSync(path.join(STATE, "openclaw.json"), JSON.stringify({ gateway: { mode: "local", port: PORT, bind: "loopback", auth: { mode: "token", token: "c265-test" } }, models: { mode: "merge", providers: { mock: { baseUrl: "http://127.0.0.1:28791/v1", apiKey: "test", api: "openai-completions", request: { allowPrivateNetwork: true }, models: [{ id: "m1", name: "m1", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096 }] } } }, agents: { defaults: { workspace: path.join(HOME, "ws"), model: { primary: "mock/m1" } } } }, null, 2));
if (DRY) spawn(process.execPath, [path.join(ROOT, "openclaw.mjs"), "gateway", "run"], { env, detached: true, stdio: "ignore" }).unref();
else { r = await keep("gateway-install", oc(["gateway", "install"], 600000)); log("gateway install rc=" + r.rc, tail(r.out + r.err, 700)); }
if (!(await waitReady("setup", 300))) { log((await task()), startup()); gwlog("setup"); fail("gateway"); }
if (!DRY && (!/state=/.test((await task())) || startup().length)) { log((await task()), startup()); fail("not a scheduled task"); }
adminFlag = /--admin/.test((await oc(["gateway", "call", "--help"], 60000)).out) ? ["--admin"] : [];
r = await keep("agent", oc(["agent", "--agent", "main", "--message", "kettle question", "--json"], 300000)); log("message rc=" + r.rc, "answered=" + /C265_ANSWER/.test(r.out)); if (!/C265_ANSWER/.test(r.out)) { console.log(tail(r.out + r.err)); fail("message"); }
await sleep(4000); if (!(await chat("before"))) { console.log(tail(fs.readFileSync(path.join(OUT, "chat-before.txt"), "utf8"))); fail("chat readback"); }
await state("before");
if (DRY) { await status("dry"); log("DRY-OK"); process.exit(0); }

const rpc = async () => { log("######## update.run through the Gateway"); let w = watch(); r = await keep("rpc-update-run", call("update.run", {}, 900000)); log("RPC rc=" + r.rc); console.log("   rpc: " + redact(tail(r.out, 6000)).replaceAll("\n", "\n   rpc: ")); console.log("   rpc-err: " + redact(tail(r.err, 1500))); if (MODE === "rpc") { const a = Date.now(); while (Date.now() - a < 2400000 && !(ver() === TO && (await ready()))) await sleep(5000); log("RPC settled after", Math.round((Date.now() - a) / 1000), "s"); await sleep(30000); } else await sleep(20000); log("RPC outage", JSON.stringify(await w())); await status("after-rpc"); gwlog("after-rpc"); await state("after-rpc"); };
await rpc();
if (MODE === "rpc") { log("RESULT updated=" + (ver() === TO), "ready=" + (await ready())); process.exit(0); }

const terminal = async (label, elevated) => {
  log("######## terminal update:", label, "gateway ready=" + (await ready()), (await task()));
  const d = path.join(OUT, label); fs.mkdirSync(d); const cmd = path.join(d, "upd.cmd"); const f = (n) => path.join(d, n);
  const clear = Object.keys(process.env).filter((k) => /^(CI|GITHUB_|RUNNER_|ACTIONS_|NODE_OPTIONS|npm_)/i.test(k) || ["FROM", "TO", "MODE"].includes(k)).map((k) => `set "${k}="`).join("\r\n");
  fs.writeFileSync(cmd, `@echo off\r\n${clear}\r\nset "PATH=${PREFIX};${path.dirname(process.execPath)};%PATH%"\r\ncd /d "%USERPROFILE%"\r\nwhoami /groups > "${f("who.txt")}" 2>&1\r\nwhere openclaw > "${f("where.txt")}" 2>&1\r\ncall openclaw update > "${f("update.log")}" 2>&1\r\necho %errorlevel%> "${f("done.txt")}"\r\n`);
  const w = watch(), a = Date.now();
  if (elevated) spawn("cmd.exe", ["/c", cmd], { env, detached: true, stdio: "ignore", windowsHide: false }).unref();
  else { const x = await run("runas.exe", ["/trustlevel:0x20000", `cmd.exe /c ${cmd}`], 60000); log(label, "runas rc=" + x.rc, tail(x.out + x.err, 300)); }
  for (let i = 0; i < 90 && !fs.existsSync(f("who.txt")); i++) await sleep(1000);
  if (!fs.existsSync(f("who.txt"))) { await w(); fail("window did not start"); }
  while (Date.now() - a < 2700000 && !fs.existsSync(f("done.txt"))) await sleep(2000);
  await sleep(3000); const read = (n) => { try { return fs.readFileSync(f(n), "utf8"); } catch { return ""; } };
  log(label, "TOKEN", read("who.txt").split("\n").filter((l) => /S-1-5-32-544|Mandatory/.test(l)).map((l) => l.replace(/\s+/g, " ").trim()).join(" | "));
  log(label, "UPDATE rc=" + (read("done.txt").trim() || "TIMEOUT"), "seconds=" + Math.round((Date.now() - a) / 1000)); console.log("   upd: " + redact(tail(read("update.log"), 5000)).replaceAll("\n", "\n   upd: "));
  await waitReady(label, 180); log(label, "OUTAGE", JSON.stringify(await w())); await status(label); await state(label); gwlog(label);
  const good = read("done.txt").trim() === "0" && ver() === TO && (await ready()); log("RESULT", label, "ok=" + good); return good; };
let good = await terminal("normal-window", false);
if (!good && ver() === FROM) good = await terminal("elevated-window", true);
if (!good && ver() === FROM) { r = await keep("stop", oc(["gateway", "stop"], 180000)); log("gateway stop rc=" + r.rc, tail(r.out + r.err, 500)); good = await terminal("normal-window-gateway-stopped", false); }
log("DONE"); process.exit(0);
