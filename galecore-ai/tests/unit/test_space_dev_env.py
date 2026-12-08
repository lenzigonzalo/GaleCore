"""El usuario de GaleCore Dev se encuentra también desde un worktree (08/12: sin él no llegaban perfil ni memoria)."""

from pathlib import Path

from galecore_ai.adapters import galecore_space


def _env(root: Path) -> Path:
    env = root / "galecore-app" / "dev" / ".local" / "env.json"
    env.parent.mkdir(parents=True)
    env.write_text('{"demo_password": "x"}', encoding="utf-8")
    return env


def test_worktree_reads_the_main_checkout_env(tmp_path, monkeypatch):
    main, tree = tmp_path / "monorepo", tmp_path / "wt"
    env = _env(main)
    tree.mkdir()
    (tree / ".git").write_text(f"gitdir: {main / '.git' / 'worktrees' / 'wt'}\n", encoding="utf-8")
    monkeypatch.setattr(galecore_space, "PRODUCT_ROOT", tree)
    assert galecore_space._dev_env() == env


def test_own_env_wins_and_no_git_file_is_fine(tmp_path, monkeypatch):
    env = _env(tmp_path)
    monkeypatch.setattr(galecore_space, "PRODUCT_ROOT", tmp_path)
    assert galecore_space._dev_env() == env
    monkeypatch.setattr(galecore_space, "PRODUCT_ROOT", tmp_path / "nada")
    assert galecore_space._dev_env() is None
