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

if (short) {
  if (!standard) { r = await oc("elevated-check", "elevated", "--version", 90000); log("TOKEN elevated window", JSON.stringify(token(r.who)), "rc=" + r.rc, "output=" + r.out.trim()); }
  showRun("short", await lastRun("short")); log("SHORT-OK"); finish(0);
}

if (!FROM.startsWith("2026.12.") && svc.task) {
  const w = watch(); r = await gatewayCall("update-run", "update.run", {}, 120000); await sleep(20000);
  const l = await lastRun("after-rpc"); log("RPC rc=" + r.rc, "outageS=" + (await w())); showRun("rpc", l);
  if (l?.status !== "failed" || l?.reason !== "managed-service-handoff-failed") { log("RESULT rpc not refused"); await sleep(1200000); showRun("rpc-late", await lastRun("rpc-late")); await state("rpc-late"); finish(0); }
}
const STARTUP = path.join(HOME, "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup");
const full = (label, r) => { log(label, "rc=" + r.rc, "seconds=" + r.s); console.log("   | " + tail(r.out, 20000).trim().replaceAll("\n", "\n   | ")); return r; };
const say = async (label, args, ms = 300000) => full(label + ": openclaw " + args, await oc(label, "normal", args, ms));
const procs = async () => tail((await ps(`Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(node|cmd|wscript|powershell|schtasks)' } | ForEach-Object { $o=Invoke-CimMethod -InputObject $_ -MethodName GetOwner -ErrorAction SilentlyContinue; if ($o.User -eq '${USER}') { "$($_.ProcessId) parent=$($_.ParentProcessId) $($_.CommandLine)" } }`)).out, 6000).trim();
const listener = async () => (await ps(`(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`)).out.trim() || "none";
const status = async (label, line = ocLine("gateway status --json")) => {
  const x = await step("reader-" + label, "normal", [line], 180000), j = json(x.out);
  log(label, "READER rc=" + x.rc, "cli=" + (j?.cli?.version ?? "?"), "runtime=" + redact(JSON.stringify(j?.service?.runtime ?? null)).slice(0, 1500));
  if (!j) console.log("   | " + tail(x.out, 3000).trim().replaceAll("\n", "\n   | "));
};
const health = async (label) => {
  const h = await oc("health-" + label, "normal", "health", 120000);
  log(label, "HEALTH rc=" + h.rc, "readyz=" + (await ready()), "listener pid=" + (await listener()), tail(h.out, 500).trim().replace(/\r?\n/g, " | "));
};
const startAndCheck = async (label) => {
  await say(label, "gateway start", 600000);
  const a = Date.now(); await sleep(30000); await health(label + "-30s");
  if (!(await waitReady(label, 270))) { await health(label + "-5min"); return false; }
  await sleep(Math.max(0, 300000 - (Date.now() - a))); await health(label + "-5min"); await state(label);
  const readable = await chat(label); return (await ready()) && readable;
};

log("######## 0 update from", FROM);
let watching = true;
const observer = (async () => { while (watching) { fs.appendFileSync(path.join(OUT, "processes.log"), `\n== ${new Date().toISOString()} ready=${await ready()} listener=${await listener()}\n${await procs()}\n`); await sleep(15000); } })();
const w = watch(), u = await oc("update", "normal", "update", 5400000);
log("TOKEN", JSON.stringify(token(u.who)), "started", new Date(Date.now() - u.s * 1000).toISOString()); full("update", u);
await waitReady("after update", 180); log("OUTAGE s=" + (await w())); watching = false; await observer;

log("######## 1 state after the update");
log("version on disk=" + installed()); await state("after"); log("processes:\n" + (await procs()));
await say("status-text", "update status"); showRun("after", await lastRun("after")); await status("after-update");
const down = !(await ready()); log("RESULT gateway down after update=" + down, "target reached=" + (installed() === TO));

log("######## 2 gateway start");
let alive = await startAndCheck("start"); log("RESULT gateway start works=" + alive);
if (!alive) {
  log("######## 3 only what the messages and docs name");
  await say("deep", "gateway status --deep"); await say("repair", "update repair", 1800000);
  alive = (await ready()) || (await startAndCheck("start-after-repair")); log("RESULT after repair works=" + alive);
  await say("status-text-after-repair", "update status");
}
if (alive) {
  log("######## 4 login item run by hand, NOT a real sign-in"); await ps(`Get-CimInstance Win32_Process | ForEach-Object { $o=Invoke-CimMethod -InputObject $_ -MethodName GetOwner -ErrorAction SilentlyContinue; if ($o.User -eq '${USER}') { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }`); await sleep(5000); log("all processes of the user ended, ready=" + (await ready()), "left:", (await procs()) || "none");
  const item = fs.readdirSync(STARTUP).find((x) => /openclaw/i.test(x)); log("item", item);
  full("login item", await step("login-item", "normal", [`wscript.exe //B "${path.win32.join(STARTUP, item ?? "missing")}"`], 120000));
  log("RESULT login item starts it=" + (await waitReady("login item", 240)));
  if (!(await ready())) await startAndCheck("start-after-item");
  log("######## 5 update once more"); const pid = await listener(), again = watch();
  await say("update-again", "update", 5400000); await sleep(60000); await health("again"); await state("again"); showRun("again", await lastRun("again"));
  log("RESULT second update outageS=" + (await again()), "same process=" + (pid === (await listener())), "version=" + installed());
}
log("######## 6 how both versions read a stopped login item");
const OLD = path.win32.join(BASE, "old");
r = await step("old-install", "normal", [`call npm install -g --prefix "${OLD}" openclaw@${FROM} --no-audit --no-fund`], 1500000); log("old install rc=" + r.rc);
const old = `node "${path.win32.join(OLD, "node_modules", "openclaw", "openclaw.mjs")}" gateway status --json`;
await status("running-new"); await status("running-old", old);
await say("stop-for-reader", "gateway stop", 300000); await sleep(5000);
await status("stopped-new"); await status("stopped-old", old);

for (const [from, to] of [[path.join(HOME, "AppData/Local/Temp/openclaw"), "tmp-openclaw"], [path.join(STATE, "logs"), "state-logs"]]) { try { fs.cpSync(from, path.join(OUT, to), { recursive: true }); } catch (e) { log("copy", to, e.code); } }
try { for (const d of fs.readdirSync(path.join(HOME, "AppData/Local/Temp")).filter((x) => x.startsWith("openclaw-update-report"))) fs.cpSync(path.join(HOME, "AppData/Local/Temp", d), path.join(OUT, d), { recursive: true }); } catch (e) { log("reports", e.code); }
finish(0);
