// Guarda del build (BF-0035): un build local nunca apunta en silencio a la Supabase de producción.
// Corre como `prebuild`; resuelve REACT_APP_SUPABASE_URL con el mismo orden que react-scripts build y corta si es
// la de producción, salvo en Vercel (VERCEL=1) o en el CI de GitHub (GITHUB_ACTIONS=true).
const fs = require("fs");
const path = require("path");

const PRODUCTION_PROJECT_REF = "vsbnukptdvsyhujgtook";
// Orden de react-scripts con NODE_ENV=production: el env del proceso manda, después estos archivos.
const ENV_FILES = [".env.production.local", ".env.local", ".env.production", ".env"];

// dotenv y dotenv-expand de react-scripts: mismo parseo y misma interpolación ($VAR) que el build.
const fromReactScripts = (name) =>
  require(require.resolve(name, { paths: [path.dirname(require.resolve("react-scripts/package.json"))] }));

// Lo mismo que react-scripts/config/env.js, sobre una copia de `env`: process.env se cambia y se restaura.
function resolveSupabaseUrl(dir, env) {
  const dotenv = fromReactScripts("dotenv");
  const dotenvExpand = fromReactScripts("dotenv-expand");
  const saved = process.env;
  process.env = { ...env };
  try {
    for (const name of ENV_FILES) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) dotenvExpand(dotenv.config({ path: file }));
    }
    return process.env.REACT_APP_SUPABASE_URL || "";
  } finally {
    process.env = saved;
  }
}

function allowedPlatform(env) {
  return env.VERCEL === "1" || env.GITHUB_ACTIONS === "true";
}

// null si el build puede seguir; si no, el mensaje de por qué corta y cómo hacerlo bien.
function check(dir, env, productionProjectRef = PRODUCTION_PROJECT_REF) {
  if (allowedPlatform(env)) return null;
  const url = resolveSupabaseUrl(dir, env);
  if (!url.includes(productionProjectRef)) return null;
  return [
    `Build cortado: REACT_APP_SUPABASE_URL apunta a la Supabase de PRODUCCIÓN (${url}).`,
    "Un build local o una demo del monitor nunca va contra producción (BF-0035).",
    "Hacelo con: python galecore-app/dev/galecore_dev.py build  (arma el bundle contra GaleCore Dev y lo verifica).",
    "El build de producción sólo corre en Vercel o en el CI.",
  ].join("\n");
}

if (require.main === module) {
  const problem = check(path.resolve(__dirname, ".."), process.env);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}

module.exports = { PRODUCTION_PROJECT_REF, resolveSupabaseUrl, check };
