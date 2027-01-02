import base64
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import galecore_dev as dev


class BrokerEncryptionConfigTests(unittest.TestCase):
    def test_api_creates_and_reuses_dev_key(self):
        config = {
            "project_ref": dev.DEV_PROJECT_REF,
            "supabase_url": "https://" + dev.DEV_PROJECT_REF + ".supabase.co",
            "anon_key": "test",
            "pooler_host": "test",
            "api_password": "test",
        }
        with (
            patch.object(dev, "load_env", return_value=config),
            patch.object(dev, "save_env") as save,
            patch.object(dev, "sh", return_value=0) as run,
        ):
            self.assertEqual(dev.cmd_api(None), 0)
            key = config["token_protection_key"]
            self.assertEqual(len(base64.b64decode(key)), 32)
            save.assert_called_once_with(config)
            self.assertEqual(run.call_args.kwargs["env"]["Security__TokenProtectionKey"], key)
            save.reset_mock()
            self.assertEqual(dev.cmd_api(None), 0)
            save.assert_not_called()
            self.assertEqual(config["token_protection_key"], key)

    def test_existing_key_is_passed_without_rotation(self):
        config = {
            "project_ref": dev.DEV_PROJECT_REF,
            "supabase_url": "https://" + dev.DEV_PROJECT_REF + ".supabase.co",
            "anon_key": "test",
            "pooler_host": "test",
            "api_password": "test",
            "token_protection_key": base64.b64encode(bytes(range(32))).decode("ascii"),
        }
        with (
            patch.object(dev, "load_env", return_value=config),
            patch.object(dev, "save_env") as save,
            patch.object(dev, "sh", return_value=0) as run,
        ):
            dev.cmd_api(None)
            save.assert_not_called()
            self.assertEqual(
                run.call_args.kwargs["env"]["Security__TokenProtectionKey"], config["token_protection_key"]
            )


if __name__ == "__main__":
    unittest.main()


class RuntimePersistenceFlagTests(unittest.TestCase):
    BASE = {"supabase_url": "https://x.supabase.co", "project_ref": "x", "anon_key": "a",
            "pooler_host": "h", "api_password": "p"}

    def test_persistence_on_by_default(self):
        self.assertEqual(dev.api_env(dict(self.BASE))["Runtime__Persistence__Enabled"], "true")

    def test_second_operator_turns_it_off(self):
        env = dev.api_env({**self.BASE, "runtime_persistence": False})
        self.assertEqual(env["Runtime__Persistence__Enabled"], "false")

    def test_owner_username_is_passed_to_the_api(self):
        env = dev.api_env({**self.BASE, "runtime_owner_username": "ana"})
        self.assertEqual(env["Runtime__OwnerUsername"], "ana")
        self.assertEqual(env["Runtime__Persistence__Enabled"], "true")

    def test_only_the_trade_window_reaches_the_paper_book_and_ibkr(self):
        for slot, folder, bridge in (("9", "trade", "http://127.0.0.1:8795"), ("0", "trade-0", ""), ("15", "trade-15", "")):
            code = ("import json, galecore_dev as d; e = d.api_env(json.loads(%r));"
                    "print(d.Path(e['Trade__DataDirectory']).name + '|' + e['Trade__IbkrBridgeUrl'])" % json.dumps(self.BASE))
            clean = {k: v for k, v in os.environ.items() if k != "GALECORE_TRADE_DIR"}
            out = subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).parent, env={**clean, "GALECORE_DEV_SLOT": slot},
                                 capture_output=True, text=True, check=True).stdout.strip()
            self.assertEqual(out, f"{folder}|{bridge}")

    def test_no_owner_username_no_key(self):
        self.assertNotIn("Runtime__OwnerUsername", dev.api_env(dict(self.BASE)))


class MonitorBuildTests(unittest.TestCase):
    """BF-0035: el build local del monitor sale contra GaleCore Dev y su bundle se verifica."""
    CONFIG = {"project_ref": dev.DEV_PROJECT_REF, "supabase_url": "https://" + dev.DEV_PROJECT_REF + ".supabase.co",
              "anon_key": "anon-dev"}

    def bundle(self, body: str) -> Path:
        tmp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(tmp_dir.cleanup)
        tmp = Path(tmp_dir.name)
        (tmp / "static" / "js").mkdir(parents=True)
        (tmp / "static" / "js" / "main.abc.js").write_text(body, encoding="utf-8")
        return tmp

    def test_build_passes_dev_env_and_checks_the_bundle(self):
        with (
            patch.object(dev, "load_env", return_value=self.CONFIG),
            patch.object(dev, "sh", return_value=0) as run,
            patch.object(dev, "check_bundle") as check,
        ):
            self.assertEqual(dev.cmd_build(None), 0)
        env = run.call_args.kwargs["env"]
        self.assertEqual(run.call_args.args[0], ["npm", "run", "build"])
        self.assertEqual(env["REACT_APP_SUPABASE_URL"], self.CONFIG["supabase_url"])
        self.assertEqual(env["REACT_APP_SUPABASE_ANON_KEY"], "anon-dev")
        self.assertEqual(env["REACT_APP_API_BASE_URL"], dev.API_URL)
        self.assertEqual(env["CI"], "true")
        check.assert_called_once_with(dev.MONITOR / "build")

    def test_bundle_with_dev_ref_passes(self):
        dev.check_bundle(self.bundle(f'url:"https://{dev.DEV_PROJECT_REF}.supabase.co"'))

    def test_production_ref_alone_is_the_front_guard_and_passes(self):
        body = f'url:"https://{dev.DEV_PROJECT_REF}.supabase.co";e.includes("{dev.PRODUCTION_PROJECT_REF}")'
        dev.check_bundle(self.bundle(body))

    def test_bundle_with_production_ref_is_rejected(self):
        body = f"https://{dev.DEV_PROJECT_REF}.supabase.co https://{dev.PRODUCTION_PROJECT_REF}.supabase.co"
        with self.assertRaises(SystemExit) as e:
            dev.check_bundle(self.bundle(body))
        self.assertIn("PRODUCCIÓN", str(e.exception))

    def test_bundle_without_dev_ref_is_rejected(self):
        with self.assertRaises(SystemExit):
            dev.check_bundle(self.bundle("sin supabase"))
