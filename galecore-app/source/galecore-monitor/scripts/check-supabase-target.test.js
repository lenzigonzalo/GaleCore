// Tests de la guarda del build (BF-0035): node --test scripts/
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");
const { check: checkSupabaseTarget, PRODUCTION_PROJECT_REF, resolveSupabaseUrl } = require("./check-supabase-target");

const productionProjectRef = "production-fixture";
const PROD = `https://${productionProjectRef}.example.invalid`;
const DEV = "https://development-fixture.example.invalid";

const check = (dir, env) => checkSupabaseTarget(dir, env, productionProjectRef);

function monitorDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

test("build local con .env.production de producción y sin env de Dev: corta con el mensaje", () => {
  const dir = monitorDir({ ".env.production": `REACT_APP_SUPABASE_URL=${PROD}\n` });
  const problem = check(dir, {});
  assert.match(problem, /PRODUCCIÓN/);
  assert.match(problem, /galecore_dev\.py build/);
});

test("URL de producción pasada a mano en local también corta", () => {
  const dir = monitorDir({ ".env.production": `REACT_APP_SUPABASE_URL=${DEV}\n` });
  assert.ok(check(dir, { REACT_APP_SUPABASE_URL: PROD }));
});

test("env de Dev (galecore_dev.py build) pasa aunque .env.production sea producción", () => {
  const dir = monitorDir({ ".env.production": `REACT_APP_SUPABASE_URL=${PROD}\n` });
  assert.strictEqual(check(dir, { REACT_APP_SUPABASE_URL: DEV }), null);
});

test("en Vercel y en el CI de GitHub sigue igual", () => {
  const dir = monitorDir({ ".env.production": `REACT_APP_SUPABASE_URL=${PROD}\n` });
  assert.strictEqual(check(dir, { VERCEL: "1" }), null);
  assert.strictEqual(check(dir, { GITHUB_ACTIONS: "true" }), null);
  assert.ok(check(dir, { VERCEL: "0", GITHUB_ACTIONS: "false" }));
});

test("orden de react-scripts: .env.local de producción gana sobre .env.production", () => {
  const dir = monitorDir({
    ".env.production": `REACT_APP_SUPABASE_URL=${DEV}\n`,
    ".env.local": `REACT_APP_SUPABASE_URL="${PROD}"\r\n`,
  });
  assert.strictEqual(resolveSupabaseUrl(dir, {}), PROD);
  assert.ok(check(dir, {}));
});

test("interpolación de dotenv-expand: $VAR que resuelve a producción también corta", () => {
  const dir = monitorDir({ ".env.local": `PROD_URL=${PROD}\nREACT_APP_SUPABASE_URL=$PROD_URL\n` });
  assert.strictEqual(resolveSupabaseUrl(dir, {}), PROD);
  assert.ok(check(dir, {}));
});

test("clave repetida en un archivo: gana la última, como dotenv", () => {
  const dir = monitorDir({ ".env.production": `REACT_APP_SUPABASE_URL=${DEV}\nREACT_APP_SUPABASE_URL=${PROD}\n` });
  assert.ok(check(dir, {}));
});

test("no toca el process.env real", () => {
  const dir = monitorDir({ ".env.production": `REACT_APP_SUPABASE_URL=${PROD}\nOTRA=x\n` });
  check(dir, {});
  assert.strictEqual(process.env.OTRA, undefined);
});

test("el proyecto configurado sigue bloqueado con la politica predeterminada", () => {
  const url = `https://${PRODUCTION_PROJECT_REF}.example.invalid`;
  assert.match(checkSupabaseTarget(monitorDir({}), { REACT_APP_SUPABASE_URL: url }), /Build cortado/);
});
