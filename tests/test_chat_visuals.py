"""Chat visuals: storage, the preview/show tools, frames, history and cleanup."""
import base64
import json

import pytest

from pcb_assistant.agent import chat_visuals as cv
from pcb_assistant.agent.agent import build_toolset
from pcb_assistant.agent.chats import ChatStore
from pcb_assistant.agent.stream import _drop_visual_pages, fit_history, follow_up_frames

PAGE = "<!doctype html><html><body><svg width=100 height=40></svg></body></html>"


def _tools(tmp_path, model="test"):
    tools = build_toolset(model, tmp_path, None).tools
    return {name: tools[name].function for name in ("visual_guide", "preview_visual", "show_visual")}


def test_save_and_find_a_visual(tmp_path):
    vid = cv.save_visual(tmp_path, PAGE)
    assert cv.visual_path(tmp_path, vid).read_text(encoding="utf-8") == PAGE
    assert cv.visual_path(tmp_path, "../chats") is None  # ids are never paths
    assert cv.visual_path(tmp_path, "0" * 16) is None


def test_refuses_empty_and_oversized_pages(tmp_path):
    with pytest.raises(ValueError):
        cv.save_visual(tmp_path, "  ")
    with pytest.raises(ValueError):
        cv.save_visual(tmp_path, "x" * (cv.MAX_HTML_CHARS + 1))


def test_show_without_desktop_app_stores_and_reports(tmp_path, monkeypatch):
    monkeypatch.delenv("PCB_BROWSER_FETCH", raising=False)
    out = _tools(tmp_path)["show_visual"](PAGE, "Buck  switching\ncycle", 99999)
    m = cv.SHOWN.match(out)
    assert m, out
    assert int(m.group(2)) == cv.MAX_HEIGHT and m.group(3) == "Buck switching cycle"
    assert cv.visual_path(tmp_path, m.group(1)) is not None


def test_show_requires_a_preview_when_one_is_possible(tmp_path, monkeypatch):
    monkeypatch.setenv("PCB_BROWSER_FETCH", "http://127.0.0.1:1/fetch")
    out = _tools(tmp_path)["show_visual"](PAGE, "t", 300)
    assert out.startswith("Preview it first")
    assert not (tmp_path / cv.VISUALS_REL).exists()


class _Resp:
    status_code = 200

    def __init__(self, body):
        self._body = body
        self.text = json.dumps(body)

    def json(self):
        return self._body


def _fake_preview(monkeypatch, calls):
    png = base64.b64encode(b"\x89PNG fake").decode()

    def post(url, json=None, headers=None, timeout=None):
        calls.append((url, json, headers))
        return _Resp({"png": png, "height": 312, "console": [{"level": "error", "text": "boom"}]})

    monkeypatch.setenv("PCB_BROWSER_FETCH", "http://127.0.0.1:9/fetch")
    monkeypatch.setenv("PCB_BROWSER_FETCH_TOKEN", "tok")
    monkeypatch.setattr(cv.requests, "post", post)


def test_preview_hands_a_seeing_model_the_screenshot(tmp_path, monkeypatch):
    from pydantic_ai import BinaryContent, ToolReturn

    calls = []
    _fake_preview(monkeypatch, calls)
    tools = _tools(tmp_path, "claude:claude-opus-5-5")
    out = tools["preview_visual"](PAGE)
    assert isinstance(out, ToolReturn)
    assert "contentHeight: 312px" in out.return_value and "[error] boom" in out.return_value
    assert isinstance(out.content[0], BinaryContent) and out.content[0].media_type == "image/png"
    url, body, headers = calls[0]
    assert url == "http://127.0.0.1:9/visual-preview" and headers == {"X-Token": "tok"}
    assert body["html"] == PAGE
    # previewed: now it may be shown
    assert cv.SHOWN.match(tools["show_visual"](PAGE, "t", 312))


def test_preview_is_text_only_for_a_blind_model(tmp_path, monkeypatch):
    _fake_preview(monkeypatch, [])
    out = _tools(tmp_path, "local:some-model")["preview_visual"](PAGE)
    assert isinstance(out, str) and "can't read images" in out


def test_preview_limit_per_turn(tmp_path, monkeypatch):
    calls = []
    _fake_preview(monkeypatch, calls)
    preview = _tools(tmp_path, "local:m")["preview_visual"]
    for _ in range(cv.MAX_PREVIEWS):
        preview(PAGE)
    assert preview(PAGE).startswith("Preview limit reached")
    assert len(calls) == cv.MAX_PREVIEWS


def test_guide_covers_theme_and_library(tmp_path):
    guide = _tools(tmp_path)["visual_guide"]()
    assert "--copper" in guide and "ohmen.sch" in guide and "preview_visual" in guide


def test_show_result_becomes_a_visual_frame():
    frames = follow_up_frames(None, "show_visual", "Visual shown [0123456789abcdef] 420px: RC filter")
    assert frames == [{"type": "visual", "id": "0123456789abcdef", "height": 420, "title": "RC filter"}]
    assert follow_up_frames(None, "show_visual", "Not shown: empty page") == []


def test_history_drops_old_pages():
    call = {"part_kind": "tool-call", "tool_name": "show_visual",
            "args": json.dumps({"html": "x" * 5000, "title": "t", "height": 300})}
    other = {"part_kind": "tool-call", "tool_name": "get_bom", "args": {"a": 1}}
    msgs = [{"kind": "response", "parts": [call, other]}]
    slim = _drop_visual_pages(msgs)[0]["parts"]
    assert slim[0]["args"]["html"].startswith("[page of 5,000 chars")
    assert slim[0]["args"]["title"] == "t"
    assert slim[1] is other
    assert "x" * 100 not in json.dumps(fit_history(msgs, 200_000))


def test_deleting_a_chat_removes_its_visuals(tmp_path):
    store = ChatStore.for_project(tmp_path)
    sid = store.new()["id"]
    vid = cv.save_visual(tmp_path, PAGE)
    keep = cv.save_visual(tmp_path, PAGE)
    turn = {"q": "draw", "a": "ok", "tools": [
        {"kind": "call", "name": "show_visual", "info": ""},
        {"kind": "result", "name": "show_visual", "info": f"Visual shown [{vid}] 300px: t"},
    ]}
    store.record(sid, turn, [])
    assert cv.shown_ids(turn["tools"]) == [vid]
    store.delete(sid)
    assert cv.visual_path(tmp_path, vid) is None
    assert cv.visual_path(tmp_path, keep) is not None
