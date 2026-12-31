"""Smoke-test the generated artifact, including the downloaded offline mode."""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
from threading import Thread

from playwright.sync_api import sync_playwright


VIEWER = Path("docs/index.html").resolve()
BEFORE = "examples/before.json"
AFTER = "examples/after.json"
CHECKS = "examples/checks.json"


def compare_files(page, before, after, rules=None):
    page.locator("#load").click()
    page.locator("#beforeFile").set_input_files(before)
    page.locator("#afterFile").set_input_files(after)
    if rules:
        page.locator("#checksFile").set_input_files(rules)
    page.locator("#files button").click()
    # Wait for a visible result without evaluating scripts in the document.
    page.locator("dialog:not([open]), #error:not(:empty)").first.wait_for(state="attached")


def smoke(page):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(VIEWER.as_uri())
    assert page.locator("tr.changed").count() == 2, errors
    for width in [320, 390, 768, 860, 1024, 1440]:
        page.set_viewport_size({"width": width, "height": 915})
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), width
        if width == 390:
            page.locator("#picker").select_option(index=0)
            assert "Report-only" in page.locator("#detail").inner_text()
    page.locator("#checks").click()
    assert page.locator(".item").count() == 4
    page.locator("#filters button").last.click()
    assert "All expected" in page.locator("#detail").inner_text()
    page.locator("#changes").click()
    page.locator("#query").fill("exclusion")
    assert page.locator(".item").count() == 1
    assert "excludeGroups" in page.locator("#detail").inner_text()
    page.locator("#query").fill("xyzzy")
    assert "No matching" in page.locator("#list").inner_text()
    with page.expect_download() as download:
        page.locator("#export").click()
    report = json.loads(Path(download.value.path()).read_text())
    cli = subprocess.run(
        ["node", "src/cli.cjs", BEFORE, AFTER, "--checks", CHECKS, "--json"],
        capture_output=True, check=False, timeout=10,
    )
    # The synthetic current snapshot deliberately violates three checks.
    assert cli.returncode == 2, cli.stderr
    assert report == json.loads(cli.stdout), "Viewer export differs from CLI"

    compare_files(page, BEFORE, BEFORE, CHECKS)
    assert "No changes" in page.locator("#list").inner_text()
    page.locator("#checks").click()
    assert page.locator("#list .passed").count() == 4
    compare_files(page, BEFORE, AFTER)
    assert page.locator("#checks").is_hidden()
    page.locator("#reset").click()
    compare_files(page, "package.json", AFTER)
    assert "policy array" in page.locator("#error").inner_text()
    page.locator("#dismiss").click()
    hostile = json.loads(Path(AFTER).read_text())
    hostile["value"][0]["displayName"] = "<img src=x onerror=alert(0)>"
    sample = {"name": "untrusted.json", "mimeType": "application/json", "buffer": json.dumps(hostile).encode()}
    compare_files(page, BEFORE, sample)
    assert page.locator("img").count() == 0 and "<img" in page.locator("#list").inner_text()

    # Exercise real HTTP downloads on loopback, serving only the public demo.
    handler = partial(SimpleHTTPRequestHandler, directory=str(VIEWER.parent))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            page.locator("#load").click()
            assert page.locator("#files").is_hidden()
            with page.expect_download() as download:
                page.locator("a.button").click()
            assert Path(download.value.path()).read_bytes() == VIEWER.read_bytes()
        finally:
            server.shutdown()
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        smoke(browser.new_page(accept_downloads=True))
        browser.close()
        print("Browser checks passed")
