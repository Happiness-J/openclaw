import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const { FROM, TO, ACCOUNT, INSTALL, FIRST, SHORT } = process.env;
const short = SHORT === "1";
const BASE = "C:\\c265", OUT = path.join(BASE, "out"), PORT = 18789;
const standard = ACCOUNT === "standard";
const USER = standard ? "c265user" : "c265admin";
const HOME = `C:\\Users\\${USER}`;
const PASSWORD = `Aa1!${crypto.randomBytes(12).toString("hex")}`;
const PREFIX = path.join(HOME, "AppData", "Roaming", "npm");
const ROOT = path.join(PREFIX, "node_modules", "openclaw");
const STATE = path.join(HOME, ".openclaw");
const NODE_DIR = path.dirname(process.execPath);
const name = `${ACCOUNT}/${INSTALL}/${FIRST} ${FROM}`;
const t0 = Date.now();
const log = (...a) => console.log(`C265 ${Math.round((Date.now() - t0) / 1000)}s [${name}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const redact = (s) => s.replaceAll(HOME.replaceAll("\\", "\\\\"), "~").replaceAll(HOME, "~").replaceAll(PASSWORD, "***");
const tail = (s, n = 1500) => redact(s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")).slice(-n);
const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } };
const finish = (code) => { log("DONE exit=" + code); process.exit(code); };
const fail = (why) => { log("SETUP-FAIL", why); finish(20); };

fs.mkdirSync(OUT, { recursive: true });

const run = (cmd, args, ms = 120000, extra = {}) => new Promise((done) => {
  let out = "", ended = false;
  const c = spawn(cmd, args, { env: { ...process.env, ...extra }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const end = (rc) => { if (!ended) { ended = true; clearTimeout(t); done({ rc, out }); } };
  const t = setTimeout(() => { c.kill(); end("timeout"); }, ms);
  c.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  c.stderr.setEncoding("utf8").on("data", (d) => (out += d));
  c.on("error", (e) => end(String(e.code)));
  c.on("exit", (code, sig) => setTimeout(() => end(code ?? sig), 300));
});
const ps = (s, ms, extra) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference='Stop'; ${s}`], ms, extra);

const start = {
  normal: (cmd) => ps(`$c=New-Object pscredential("$env:COMPUTERNAME\\${USER}",(ConvertTo-SecureString $env:C265_PW -AsPlainText -Force)); Start-Process -FilePath cmd.exe -ArgumentList '/c','${cmd}' -Credential $c -LoadUserProfile -WorkingDirectory '${BASE}'`, 120000, { C265_PW: PASSWORD }),
  elevated: (cmd) => ps(`$a=New-ScheduledTaskAction -Execute cmd.exe -Argument '/c ${cmd}' -WorkingDirectory '${BASE}'; $s=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 3); Register-ScheduledTask -TaskName c265-elevated -Action $a -Settings $s -User "$env:COMPUTERNAME\\${USER}" -Password $env:C265_PW -RunLevel Highest -Force | Out-Null; Start-ScheduledTask -TaskName c265-elevated`, 120000, { C265_PW: PASSWORD }),
};
const clear = Object.keys(process.env)
  .filter((k) => /^(CI|GITHUB_|RUNNER_|ACTIONS_|NODE_OPTIONS|npm_)/i.test(k) || ["FROM", "TO", "ACCOUNT", "INSTALL", "FIRST", "SHORT"].includes(k))
  .map((k) => `set "${k}="`);
let n = 0;
const step = async (label, level, lines, ms = 300000) => {
  const id = `${String(++n).padStart(2, "0")}-${label}`;
  const f = (x) => path.join(OUT, `${id}.${x}`);
  const body = ["@echo off", ...clear,
    `set "USERPROFILE=${HOME}"`, `set "HOMEDRIVE=C:"`, `set "HOMEPATH=${HOME.slice(2)}"`, `set "USERNAME=${USER}"`,
    `set "APPDATA=${HOME}\\AppData\\Roaming"`, `set "LOCALAPPDATA=${HOME}\\AppData\\Local"`,
    `set "TEMP=${HOME}\\AppData\\Local\\Temp"`, `set "TMP=${HOME}\\AppData\\Local\\Temp"`,
    `set "PATH=${PREFIX};${NODE_DIR};C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Program Files\\Git\\cmd"`,
    `cd /d "${HOME}"`, `whoami /user /groups > "${f("who")}" 2>&1`,
    `call :work > "${f("out")}" 2>&1`, `set "RC=%errorlevel%"`,
    `> "${f("tmp")}" echo RC=%RC%`, `move /y "${f("tmp")}" "${f("rc")}" >nul`, "exit /b 0", ":work", ...lines, "exit /b %errorlevel%", ""];
  fs.writeFileSync(f("cmd"), body.join("\r\n"));
  const a = Date.now(), launched = await start[level](f("cmd"));
  if (launched.rc !== 0) { log(id, "LAUNCH-FAIL rc=" + launched.rc, tail(launched.out, 600)); return { rc: "launch", out: "", who: "", s: 0 }; }
  while (Date.now() - a < ms && !fs.existsSync(f("rc"))) await sleep(1000);
  const who = read(f("who"));
  return { rc: read(f("rc")).match(/RC=(-?\d+)/)?.[1] ?? "timeout", out: read(f("out")), who, s: Math.round((Date.now() - a) / 1000) };
};
const token = (who) => {
  const level = who.match(/S-1-16-(\d+)/)?.[1];
  const admin = who.split("\n").find((l) => l.includes("S-1-5-32-544"));
  return { integrity: { 8192: "medium", 8448: "medium-plus", 12288: "high", 16384: "system" }[level] ?? level ?? "none", administrators: !admin ? "not a member" : /deny only/i.test(admin) ? "deny only" : "enabled", interactive: /S-1-5-4\s/.test(who) };
};
const ocLine = (args) => `call openclaw ${args}`;
const oc = (label, level, args, ms) => step(label, level, [ocLine(args)], ms);
const json = (s) => { const i = s.indexOf("{"); if (i < 0) return undefined; for (let e = s.lastIndexOf("}"); e > i; e = s.lastIndexOf("}", e - 1)) { try { return JSON.parse(s.slice(i, e + 1)); } catch {} } return undefined; };

const ready = () => new Promise((r) => { const q = http.get({ host: "127.0.0.1", port: PORT, path: "/readyz", timeout: 2000 }, (x) => { x.resume(); r(x.statusCode === 200); }); q.on("error", () => r(false)); q.on("timeout", () => { q.destroy(); r(false); }); });
const waitReady = async (label, s) => { const a = Date.now(); while (Date.now() - a < s * 1000) { if (await ready()) { log(label, "READY after", Math.round((Date.now() - a) / 1000), "s"); return true; } await sleep(1000); } log(label, "NOT READY in", s, "s"); return false; };
const watch = () => { let longest = 0, from = 0, stop = false; const p = (async () => { while (!stop) { if (await ready()) { if (from) longest = Math.max(longest, Date.now() - from); from = 0; } else from ||= Date.now(); await sleep(1000); } if (from) longest = Math.max(longest, Date.now() - from); return Math.round(longest / 1000); })(); return () => { stop = true; return p; }; };
const service = async () => {
  const r = await ps(`Get-ScheduledTask | Where-Object TaskName -like 'OpenClaw*' | ForEach-Object { "$($_.TaskName) user=$($_.Principal.UserId) logon=$($_.Principal.LogonType) level=$($_.Principal.RunLevel) state=$($_.State) enabled=$($_.Settings.Enabled)" }; Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { $o=Invoke-CimMethod -InputObject (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)") -MethodName GetOwner; "listener user=$($o.User)" }`);
  let startup = [];
  try { startup = fs.readdirSync(path.join(HOME, "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup")).filter((x) => /openclaw/i.test(x)); } catch {}
  return { text: (r.out.trim().replace(/\r?\n/g, " | ") || "no task") + " startup=" + JSON.stringify(startup), task: /OpenClaw[^|]*logon=/.test(r.out), startup: startup.length > 0 };
};
const settings = () => { try { const c = JSON.parse(read(path.join(STATE, "openclaw.json"))); return JSON.stringify({ port: c.gateway?.port, bind: c.gateway?.bind, auth: c.gateway?.auth?.token === "c265-test", model: c.agents?.defaults?.model?.primary, provider: !!c.models?.providers?.mock }); } catch (e) { return "unreadable " + e.message; } };
let admin = "";
const gatewayCall = (label, method, params, ms) => { const p = path.join(BASE, `${label}.mjs`); fs.writeFileSync(p, `import{spawnSync}from"node:child_process";const r=spawnSync(process.execPath,[${JSON.stringify(path.join(ROOT, "openclaw.mjs"))},"gateway","call",${JSON.stringify(method)},${admin ? '"--admin",' : ""}"--params",${JSON.stringify(JSON.stringify(params))},"--timeout","${ms}","--json"],{encoding:"utf8"});process.stdout.write(r.stdout+r.stderr);process.exit(r.status??1);`); return step(label, "normal", [`node "${p}"`], ms + 60000); };
const chat = async (label) => { const r = await gatewayCall("chat-" + label, "chat.history", { sessionKey: "agent:main:main", limit: 20 }, 60000); const ok = /kettle question/.test(r.out) && /C265_ANSWER/.test(r.out); log(label, "CHAT readable=" + ok, "rc=" + r.rc); return ok; };
const lastRun = async (label) => { const r = await oc("status-" + label, "normal", "update status --json", 180000); return json(r.out)?.lastRun ?? null; };
const showRun = (label, l) => log(label, "LASTRUN", redact(JSON.stringify(l && { runId: l.runId, trigger: l.trigger, status: l.status, reason: l.reason, before: l.before?.version, after: l.after?.version, running: l.verification?.runningVersion, downtimeMs: l.downtimeMs, nextAction: l.origin?.nextAction, failed: l.steps?.filter((s) => s.status === "failed") })).slice(0, 4000));
const state = async (label) => { log(label, "STATE", (await service()).text, "ready=" + (await ready()), "settings=" + settings()); };

http.createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => {
  let j = {}; try { j = JSON.parse(b); } catch {}
  const base = { id: "c265", created: 1, model: "m1" }, usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
  if (!j.stream) { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "C265_ANSWER" }, finish_reason: "stop" }], usage })); return; }
  r.writeHead(200, { "content-type": "text/event-stream" });
  for (const c of [{ delta: { role: "assistant", content: "C265_ANSWER" }, finish_reason: null }, { delta: {}, finish_reason: "stop" }]) r.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, ...c }] })}\n\n`);
  r.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [], usage })}\n\n`); r.end("data: [DONE]\n\n");
}); }).listen(28791, "127.0.0.1").unref();

const uac = await ps(`$k='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System'; $v=Get-ItemProperty $k; "EnableLUA=$($v.EnableLUA) FilterAdministratorToken=$($v.FilterAdministratorToken) ConsentPromptBehaviorAdmin=$($v.ConsentPromptBehaviorAdmin)"; "sid=$(([Security.Principal.WindowsIdentity]::GetCurrent()).User.Value -replace '\\d+-(\\d+)$','x-$1')"`);
log("node", process.version, "windows", os.release(), uac.out.trim().replace(/\r?\n/g, " "), "short=" + short);
{
  const r = await ps(`New-LocalUser -Name ${USER} -Password (ConvertTo-SecureString $env:C265_PW -AsPlainText -Force) -PasswordNeverExpires | Out-Null; Add-LocalGroupMember -Group Users -Member ${USER} -ErrorAction SilentlyContinue`, 60000, { C265_PW: PASSWORD });
  if (r.rc !== 0) fail("user: " + tail(r.out, 500));
  if (!standard) { const a = await ps(`Add-LocalGroupMember -Group Administrators -Member ${USER}`); if (a.rc !== 0) fail("administrator: " + tail(a.out, 500)); }
  const right = await ps(`$sid=(Get-LocalUser ${USER}).SID.Value; secedit /export /cfg '${BASE}\\sec.inf' /areas USER_RIGHTS | Out-Null; $t=Get-Content '${BASE}\\sec.inf' | ForEach-Object { if ($_ -like 'SeBatchLogonRight*') { "$_,*$sid" } else { $_ } }; Set-Content '${BASE}\\sec.inf' $t -Encoding Unicode; secedit /configure /db '${BASE}\\sec.sdb' /cfg '${BASE}\\sec.inf' /areas USER_RIGHTS | Out-Null; "exit=$LASTEXITCODE"`);
  log("batch logon right", right.out.trim());
}
const acl = await run("icacls.exe", [BASE, "/grant", `${USER}:(OI)(CI)F`]); if (acl.rc !== 0) fail("acl " + acl.out);
await ps(`$c=New-Object pscredential("$env:COMPUTERNAME\\${USER}",(ConvertTo-SecureString $env:C265_PW -AsPlainText -Force)); Start-Process -FilePath cmd.exe -ArgumentList '/c','exit' -Credential $c -LoadUserProfile -WorkingDirectory '${BASE}' -Wait`, 120000, { C265_PW: PASSWORD });
log("profile exists=" + fs.existsSync(path.join(HOME, "AppData")));

let r = await step("token-normal", "normal", ["ver"], 90000);
const normal = token(r.who);
log("TOKEN normal", JSON.stringify(normal), "rc=" + r.rc, "output=" + (r.out.trim().length > 0));
const genuine = normal.integrity === "medium" && normal.administrators !== "enabled";
if (!genuine) fail("the normal window is not a genuine non-elevated window");

fs.writeFileSync(path.join(BASE, "openclaw.json"), JSON.stringify({ gateway: { mode: "local", port: PORT, bind: "loopback", auth: { mode: "token", token: "c265-test" } }, models: { mode: "merge", providers: { mock: { baseUrl: "http://127.0.0.1:28791/v1", apiKey: "test", api: "openai-completions", request: { allowPrivateNetwork: true }, models: [{ id: "m1", name: "m1", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096 }] } } }, agents: { defaults: { workspace: path.join(HOME, "ws"), model: { primary: "mock/m1" } } } }, null, 2));
r = await step("npm-install", "normal", [`mkdir "${HOME}\\ws" "${STATE}" "${PREFIX}" 2>nul`, `copy /y "${BASE}\\openclaw.json" "${STATE}\\openclaw.json"`, `> "${HOME}\\.npmrc" echo prefix=${PREFIX}`, `call npm install -g openclaw@${FROM} --no-audit --no-fund`], 1500000);
const installed = () => { try { return JSON.parse(read(path.join(ROOT, "package.json"))).version; } catch { return "none"; } };
log("npm install rc=" + r.rc, "version=" + installed(), "seconds=" + r.s); if (installed() !== FROM) { console.log(tail(r.out)); fail("npm install"); }

if (INSTALL === "elevated") {
  if (standard) { const a = await ps(`Add-LocalGroupMember -Group Administrators -Member ${USER}`); if (a.rc !== 0) fail("promote " + tail(a.out)); }
  r = await oc("gateway-install", "elevated", "gateway install", 600000);
  const t = token(r.who); log("TOKEN elevated", JSON.stringify(t));
  if (t.integrity !== "high" || t.administrators !== "enabled") fail("the elevated window is not elevated");
} else r = await oc("gateway-install", "normal", "gateway install", 600000);
log("GATEWAY INSTALL rc=" + r.rc, tail(r.out, 1800));
let up = await waitReady("setup", 180);
if (standard && INSTALL === "elevated") {
  await ps(`Remove-LocalGroupMember -Group Administrators -Member ${USER}; Unregister-ScheduledTask -TaskName c265-elevated -Confirm:$false; Get-ScheduledTask | Where-Object TaskName -like 'OpenClaw*' | Stop-ScheduledTask`);
  await sleep(5000); const again = await ps(`Get-ScheduledTask | Where-Object TaskName -like 'OpenClaw*' | Start-ScheduledTask; Start-Sleep 5; Get-ScheduledTask | Where-Object TaskName -like 'OpenClaw*' | Get-ScheduledTaskInfo | ForEach-Object { "lastRun=$($_.LastRunTime) result=$($_.LastTaskResult)" }`); log("task restarted rc=" + again.rc, tail(again.out, 500));
  up = await waitReady("restarted as a standard user", 180);
  r = await step("token-after-demotion", "normal", ["ver"], 90000); log("TOKEN after demotion", JSON.stringify(token(r.who)));
}
const svc = await service(); log("SERVICE", svc.text);
if (!up) { r = await oc("gateway-status", "normal", "gateway status --deep", 180000); console.log(tail(r.out, 2500)); fail("the Gateway did not start"); }
r = await oc("call-help", "normal", "gateway call --help", 60000); admin = /--admin/.test(r.out) ? "--admin" : "";
r = await oc("message", "normal", 'agent --agent main --message "kettle question" --json', 300000);
if (!/C265_ANSWER/.test(r.out)) { console.log(tail(r.out)); fail("message rc=" + r.rc); }
await sleep(4000); if (!(await chat("before"))) fail("chat readback"); await state("before");
r = await oc("version", "normal", "--version", 60000); log("VERSION", r.out.trim(), "rc=" + r.rc);
r = await step("exit-code-check", "normal", ["exit /b 7"], 60000); if (r.rc !== "7") fail("exit code check read " + r.rc);


const reader = path.join(BASE, "reader.mjs");
fs.writeFileSync(reader, `
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";
const [label, limit] = process.argv.slice(2);
const dist = ${JSON.stringify(path.join(ROOT, "dist"))};
const calls = [], real = cp.spawnSync;
cp.spawnSync = (file, args, options) => {
  const text = (args ?? []).join(" ");
  const kind = /Get-NetTCPConnection -ErrorAction Stop/.test(text) ? "port" : /Get-CimInstance Win32_Process -ErrorAction Stop/.test(text) ? "processes" : path.win32.basename(String(file)).toLowerCase();
  const opts = kind === "port" && limit === "60s" ? { ...options, timeout: 60000 } : options;
  const a = performance.now(), r = real(file, args, opts), ms = Math.round(performance.now() - a);
  const c = { kind, limitMs: opts?.timeout ?? null, ms, status: r.status, error: r.error?.code ?? null, cutOff: r.error?.code === "ETIMEDOUT" };
  if (kind === "port") c.listeners = String(r.stdout ?? "").trim().slice(0, 12);
  if (kind === "processes") { try { const j = JSON.parse(String(r.stdout).trim() || "[]"); c.count = Array.isArray(j) ? j.length : 1; } catch { c.count = "unreadable"; } }
  if (r.status !== 0) c.stderr = String(r.stderr ?? "").replace(/\\s+/g, " ").slice(0, 200);
  calls.push(c);
  return r;
};
syncBuiltinESMExports();
const find = async (name) => {
  for (const f of fs.readdirSync(dist).filter((x) => /^(service|restart-health)-.*\\.mjs$/.test(x))) {
    const t = fs.readFileSync(path.join(dist, f), "utf8");
    if (!t.includes("function " + name + "(")) continue;
    const m = await import(pathToFileURL(path.join(dist, f)).href);
    const fn = Object.values(m).find((v) => typeof v === "function" && v.name === name);
    if (fn) return fn;
  }
  throw new Error("missing " + name);
};
const out = { label, limit };
try {
  const read = await find("readGatewayServiceState"), service = (await find("resolveGatewayService"))();
  if (label.startsWith("wait")) {
    const waitFor = await find("waitForGatewayHealthyRestart"), createDeadline = await find("createGatewayRestartDeadline");
    const deadline = createDeadline({ timeoutMs: 300000 }), a = performance.now(), seen = [];
    let phase = "none", since = a; const phases = {}, inner = deadline.read.bind(deadline);
    deadline.read = async (name, operation) => { const b = performance.now(); phase = name; try { return await inner(name, operation); } finally { const p = (phases[name] ??= { n: 0, ms: 0, max: 0 }); const ms = Math.round(performance.now() - b); p.n++; p.ms += ms; p.max = Math.max(p.max, ms); } };
    try {
      const s = await waitFor({ service, port: 18789, env: process.env, deadline, signal: deadline.signal, timeoutMs: 300000, deadlineOutcome: "snapshot", expectedVersion: "2026.12.22", requireChannelHealth: false, supervisorKeepsAlive: false,
        onObservation: (x) => seen.push([Math.round((performance.now() - a) / 1000), x.runtime.status, x.portUsage.status, x.runtime.detail]) });
      out.outcome = s.waitOutcome; out.status = s.runtime?.status; out.detail = s.runtime?.detail;
    } catch (e) { out.thrown = String(e?.message ?? e).slice(0, 400); }
    out.ms = Math.round(performance.now() - a); out.lastPhase = phase; out.phases = phases; out.rounds = seen.length; out.seen = [...seen.slice(0, 4), ...seen.slice(4).slice(-3)];
    out.calls = calls.slice(0, 12); out.portMs = calls.filter((c) => c.kind === "port").map((c) => c.ms);
    console.log("READ " + JSON.stringify(out)); process.exit(0);
  }
  const a = performance.now();
  try {
    const s = await read(service, { env: process.env, requireEffective: true, requireLoadedCommand: true, requireExclusiveState: true, timeoutMs: 1800000 });
    out.status = s.runtime?.status; out.detail = s.runtime?.detail; out.command = !!s.command; out.startupEntry = s.runtime?.windowsStartupEntry === true; out.inspectionFailure = !!s.runtime?.inspectionFailure;
  } catch (e) { out.thrown = String(e?.message ?? e).slice(0, 400); }
  out.ms = Math.round(performance.now() - a);
} catch (e) { out.broken = String(e?.stack ?? e).slice(0, 600); }
out.calls = calls;
console.log("READ " + JSON.stringify(out));
setTimeout(() => process.exit(0), 500);
`);
const line = (label, limit) => `node "${reader}" ${label} ${limit}`;
const results = [];
const collect = (label, r) => {
  const rows = r.out.split(/\r?\n/).filter((l) => l.startsWith("READ ")).map((l) => JSON.parse(l.slice(5)));
  for (const x of rows) { results.push(x); log("READ", redact(JSON.stringify(x))); }
  if (!rows.length || r.rc !== "0") log(label, "rc=" + r.rc, "seconds=" + r.s, tail(r.out, 1500));
  return rows;
};
const pairs = async (label, count) => { for (let i = 1; i <= count; i++) for (const limit of i % 2 ? ["5s", "60s"] : ["60s", "5s"]) collect(label, await step(`${label}-${i}-${limit}`, "normal", [line(`${label}-${i}`, limit)], 300000)); };
if (!svc.startup || svc.task) fail("not a login item install: " + svc.text);

log("######## running");
await pairs("running", 3);
log("still ready=" + (await ready()));

const reinstall = [`call npm uninstall -g openclaw --no-audit --no-fund`, `call npm install -g openclaw@${FROM} --no-audit --no-fund --prefer-offline`];
r = await step("stop", "normal", [ocLine("gateway stop --force")], 300000); log("STOP rc=" + r.rc, tail(r.out, 600));
await sleep(5000); log("stopped: ready=" + (await ready())); await state("stopped");
if (await ready()) fail("the Gateway did not stop");
const cold = async (label, extra, order) => {
  log("######## " + label);
  const x = await step(label, "normal", [...reinstall, ...extra, `echo READY %time%`, ...order.map((l) => line(label, l))], 1800000);
  log(label, "seconds=" + x.s, "version=" + installed()); collect(label, x);
};
await cold("cold-install", [], ["5s", "60s"]);
await cold("cold-install-reversed", [], ["60s", "5s"]);
await cold("cold-doctor", [ocLine("doctor --fix --non-interactive >nul 2>&1")], ["5s", "60s"]);
log("before warm: ready=" + (await ready()));
await pairs("stopped", 5);
log("######## the real wait, at most 5 minutes each");
for (const limit of ["5s", "60s"]) collect("wait", await step("wait-" + limit, "normal", [line("wait", limit)], 480000));
log("######## running again");
r = await oc("start", "normal", "gateway start", 300000); log("START rc=" + r.rc, tail(r.out, 400));
if (await waitReady("start", 180)) await pairs("running-again", 2);
const wrong = results.filter((x) => x.label.startsWith("running") && x.status === "stopped");
log("RESULT reads=" + results.length, "running read as stopped=" + wrong.length);
for (const g of ["running", "cold", "stopped"]) for (const l of ["5s", "60s"]) { const x = results.filter((y) => y.label.startsWith(g) && y.limit === l); const port = x.flatMap((y) => y.calls.filter((c) => c.kind === "port")); log("RESULT", g, l, JSON.stringify(x.map((y) => y.status ?? "error")), "port ms=" + JSON.stringify(port.map((c) => c.ms)), "cut off=" + port.filter((c) => c.cutOff).length); }
finish(0);
