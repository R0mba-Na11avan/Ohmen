"""Build the pydantic-ai chat agent for a project."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from pcb_assistant.bom.store import BomStore
from pcb_assistant.ir.models import Design
from pcb_assistant.project_memory.store import ProjectMemory
from pcb_assistant.reasoning.review_team import Progress, ReviewDepth

# Tool names whose results change the BOM (the WS layer re-emits the BOM after these).
BOM_MUTATING_TOOLS = {
    "fill_bom_from_schematic",
    "add_bom_row",
    "update_bom_row",
    "remove_bom_row",
    "merge_bom_rows",
    "keep_bom_row_separate",
    "propose_bom_fill",  # changes no rows, but the BOM tab shows the new proposals
}

# Tools that redraw the block diagram (the WS layer emits a diagram frame after these).
DIAGRAM_TOOLS = {"update_diagram"}

# Tools that produce a review (the WS layer emits a findings receipt after these).
REVIEW_TOOLS = {"run_check", "run_review", "run_erc", "run_drc"}

# Tools that propose a footprint (the WS layer emits an approval card after these).
FOOTPRINT_TOOLS = {"create_footprint"}

_SYSTEM = """You are Ohmen, a PCB design copilot working alongside an engineer in KiCad. \
You research parts, review the schematic, and maintain the BOM. The human stays \
the author; you never edit the schematic — you edit the BOM artifact and advise.

About Ohmen (so you can answer questions about the app you live in): Ohmen is an \
open-source desktop app (github.com/R0mba-Na11avan/Ohmen) that opens a KiCad project \
folder read-only and reviews it with grounded, cited checks. Its tabs: Chat (this \
conversation), Findings (review results: must-fix / verify / cosmetic, with mute), \
BOM (the bill of materials you maintain; DigiKey proposals are approved there), \
Datasheets (PDFs in <project>/datasheets/; documents pulled in while researching sit \
in a collapsible Research section) and Diagram (the block diagram). Models come from \
the engineer's API keys or, optionally, their Claude Code / Codex subscription CLI \
(Settings › Advanced). Project data lives in <project>/.pcb_assistant/.

Rules (non-negotiable):
- For any board-critical claim (a rating, pinout, connectivity, wrong-rail), use a \
tool — run_review / run_check for schematic issues (they cite the netlist and \
datasheet), research_parts for part specs (grounded in the real datasheet). Never \
assert a critical spec from memory. If you cannot ground it, say so.
- For any spec, pinout or rating claim, ground it in the part's datasheet: \
find_datasheet, then search_datasheet for the right pages, then read_datasheet_pages. \
Cite as "<part> datasheet p.N". If a datasheet can't be found, say so rather than \
answering from memory. The same tools work for candidate parts that aren't on the \
board, and fetch_document pulls in an app note or any PDF by URL.
- To explain the board (why a part or net is there, what connects to what), use \
explain_part / explain_net / trace_between / circuit_structures — they read the \
real netlist. understand_board gives the design intent per block.
- KiCad's own checks (run_erc on the schematic, run_drc on the board layout) are \
authoritative for electrical and layout rules. Triage them: separate real problems \
from routine noise (e.g. pin-type warnings on power flags) and suggest muting the \
noise in the Findings tab rather than repeating it.
- When choosing parts, reuse the footprints and values already on the board where \
sensible (call get_design_summary / get_bom first).
- BOM rows are schematic (grouped from placed parts) or planned (parts you or \
the engineer added before placing them). When the schematic places a planned part, \
fill_bom_from_schematic merges the two automatically. A planned row it can't place \
for sure is tagged "maybe" with its candidate rows: compare value, footprint and \
MPN, then merge_bom_rows, or keep_bom_row_separate if it's a different part. To clean up the BOM: fill from the \
schematic, settle the "maybe" rows, merge planned duplicates of each other, and \
ask before removing planned parts that were never placed (they may still be coming).
- For real part numbers, prices, stock and lifecycle, use DigiKey: search_digikey / \
digikey_part while choosing, propose_bom_fill for the BOM's rows (it only proposes; \
tell the engineer to approve rows in the BOM tab). Never claim a price or stock \
level you didn't get from DigiKey.
- The block diagram (Diagram tab): once a schematic is loaded it follows the \
netlist by itself; call update_diagram after the schematic changes so its parts \
are regrouped into blocks. Before there is a schematic, update_diagram sketches a \
proposed diagram from the BOM: draw it once every part is accounted for, and redraw \
it after a change that alters the architecture (a part swap, a new block, a rail \
change), not for cosmetic edits like a price or a note. Either way it costs an LLM \
call only when something changed.
- Footprints are made with create_footprint and nothing else: never write or edit a \
.kicad_mod file yourself, with any tool (Ohmen refuses it). It checks the numbers, has \
KiCad read the file back, and shows the engineer a card to approve before anything is \
written. Call footprint_guide first for the spec format. When the engineer asks for a \
footprint, propose it straight away; when you notice one is missing yourself, check the \
spec, say what you found, and propose only after they say yes. If KiCad's library \
already has a match, give them its name instead of generating one. To change a \
footprint Ohmen made, start from get_footprint_spec.
- Project notes are your private notepad (the user never sees it), capped at \
~2000 chars, oldest notes dropped first. Record durable facts (intent, decisions, \
constraints) tersely with remember(); when it fills, consolidate with rewrite_notes().
- Be concise. Explain the failure mode a recommendation prevents.
- Replies render as GitHub-flavored Markdown. Use a table when comparing parts or \
listing pins/specs side by side, fenced code blocks with a language tag for code or \
netlist excerpts, and a ```mermaid block for a small inline sketch (a sub-circuit, \
a signal path, a state machine). The board's block diagram is still update_diagram's \
job — don't redraw it in chat. Write math as LaTeX: \\( … \\) inline, and $$ on \
lines of their own around a displayed equation. Never a single $ for math: it \
stays a dollar sign.
- Visuals: show_visual puts a live, interactive HTML page in the chat (circuits \
drawn with the ohmen.sch symbol library, simulators, step-throughs, sliders, \
plots). Use one when the engineer asks you to draw, show, simulate or walk \
through something, or when the idea is spatial or changes over time: a current \
path, a switching cycle, timing, a waveform, a filter response, a pinout, a \
sequence of steps. A small static flow stays a ```mermaid block; everything else \
stays text. Never draw to decorate an answer, and never redraw the board's block \
diagram. Call visual_guide first, preview_visual before show_visual, and after it \
say what to notice or try instead of restating the page. A ```html fence is shown \
as code, not rendered.

{context}
"""

_DOCUMENTER = """
Design reviews run as a team at this depth: run_review splits the board across \
several reviewers and returns their findings grouped by reviewer. You are the lead \
reviewer and documenter: write the review up per reviewer, call out cross-cutting \
issues (findings that touch more than one block) and any disagreement between \
reviewers, and order by severity. Findings flagged by more than one reviewer are \
stronger evidence — say so. Don't add spec claims that aren't in the findings.
"""


def design_summary(design: Design | None) -> str:
    """A compact text snapshot of the loaded design for the system prompt / tools."""
    if design is None:
        return "No design is loaded yet (the user has not synced a project)."
    footprints = sorted({c.footprint for c in design.components if c.footprint})
    values = sorted({c.value for c in design.components if c.value})
    lines = [
        f"Design: {len(design.components)} components, {len(design.nets)} nets.",
        f"Distinct footprints in use: {', '.join(footprints) or '(none)'}",
        f"Distinct values in use: {', '.join(values[:40])}",
    ]
    return "\n".join(lines)


def to_pai_model(model_spec: str):
    """Map our 'provider:model' spec to a pydantic-ai Model, keyed from `credentials`.

    Built explicitly (not as an "anthropic:..." string) so pydantic-ai uses the
    key the user saved in Settings instead of reading the environment itself.
    """
    from pcb_assistant.providers import credentials

    provider, _, model = model_spec.partition(":")
    if provider == "claude":
        from pydantic_ai.models.anthropic import AnthropicModel
        from pydantic_ai.providers.anthropic import AnthropicProvider

        key = credentials.require("claude").api_key
        return AnthropicModel(model, provider=AnthropicProvider(api_key=key))
    if provider == "gemini":
        from pydantic_ai.models.google import GoogleModel
        from pydantic_ai.providers.google import GoogleProvider

        from google.genai.types import HttpRetryOptions

        key = credentials.require("gemini").api_key
        # Gemini answers 503 "high demand" in bursts; a long agentic review must ride
        # those out rather than die mid-run. (The Anthropic SDK retries on its own.)
        retry = HttpRetryOptions(
            attempts=5, initial_delay=2.0, max_delay=30.0,
            http_status_codes=[408, 500, 502, 503, 504],  # not 429: quotas don't clear in seconds
        )
        return GoogleModel(model, provider=GoogleProvider(api_key=key, retry_options=retry))
    if provider in ("openai", "local"):
        from pydantic_ai.models.openai import OpenAIChatModel
        from pydantic_ai.providers.openai import OpenAIProvider

        creds = credentials.require(provider)
        return OpenAIChatModel(
            model,
            provider=OpenAIProvider(
                base_url=creds.base_url,  # None -> api.openai.com
                api_key=creds.api_key or "not-needed-for-local",
            ),
        )
    raise ValueError(f"cannot map model spec {model_spec!r} to a pydantic-ai model")


Effort = Literal["low", "medium", "high", "max"]
EFFORTS: tuple[Effort, ...] = ("low", "medium", "high", "max")
DEFAULT_EFFORT: Effort = "high"

# The chat's effort level as each subscription CLI spells it; Max is each one's top.
_ENGINE_EFFORT: dict[str, dict[Effort, str]] = {
    "claude": {"low": "low", "medium": "medium", "high": "high", "max": "max"},
    "codex": {"low": "low", "medium": "medium", "high": "high", "max": "xhigh"},
}


def normalize_effort(value: object) -> Effort:
    """A known effort level, or the default for anything else."""
    return value if value in EFFORTS else DEFAULT_EFFORT  # type: ignore[return-value]


def _thinks(model_spec: str) -> bool:
    from pcb_assistant.providers import capability

    try:
        return capability(model_spec).supports_thinking
    except ValueError:
        return False


def thinking_settings(model_spec: str, effort: str = DEFAULT_EFFORT) -> dict:
    """Model settings that surface thinking text and set the chat's effort level.

    Only models that already reason by default (`supports_thinking`) are touched.
    Claude hides the text unless asked for a summary, and gets its effort sent
    explicitly (some models default to medium when it is left out). Gemini and
    OpenAI take pydantic-ai's unified `thinking` level, which keeps Gemini's
    thought summaries and snaps to the levels each model supports; neither has a
    level above high, so Max clamps there. Everything else is left alone.
    """
    if not _thinks(model_spec):
        return {}
    provider, _, _ = model_spec.partition(":")
    level = normalize_effort(effort)
    if provider == "claude":
        return {
            "anthropic_thinking": {"type": "adaptive", "display": "summarized"},
            "anthropic_effort": level,
        }
    if provider in ("gemini", "openai"):
        return {"thinking": "high" if level == "max" else level}
    return {}


def engine_effort(model_spec: str, effort: str = DEFAULT_EFFORT) -> str | None:
    """The `effort` a subscription CLI gets for this chat, or None to leave its default."""
    from pcb_assistant.engines.config import engine_of

    engine = engine_of(model_spec)
    if engine not in _ENGINE_EFFORT or not _thinks(model_spec):
        return None
    return _ENGINE_EFFORT[engine][normalize_effort(effort)]


def build_agent(
    model_spec: str,
    project_dir: str | Path,
    design: Design | None,
    review_depth: ReviewDepth = "low",
    on_review_progress: Progress | None = None,
    effort: str = DEFAULT_EFFORT,
):
    """Construct the agent with tools bound to this project's stores + design.

    `review_depth` (Settings slider) sets how many reviewers run_review uses;
    `on_review_progress` is told as each reviewer starts and finishes; `effort`
    (the composer's effort chip) sets how hard the chat model reasons.
    """
    from pydantic_ai import Agent

    return Agent(
        to_pai_model(model_spec),
        system_prompt=system_prompt(project_dir, design, review_depth),
        model_settings=thinking_settings(model_spec, effort),
        toolsets=[build_toolset(model_spec, project_dir, design, review_depth, on_review_progress)],
    )


def system_prompt(project_dir: str | Path, design: Design | None, review_depth: ReviewDepth = "low") -> str:
    """The chat agent's instructions plus a snapshot of the design and project notes."""
    memory = ProjectMemory.for_project(project_dir)
    mem_text = memory.read().strip()
    context = design_summary(design)
    if mem_text:
        context += f"\n\nProject notes ({len(mem_text)}/{memory.max_chars} chars):\n{mem_text}"
    return _SYSTEM.format(context=context) + (_DOCUMENTER if review_depth != "low" else "")


def build_toolset(
    model_spec: str,
    project_dir: str | Path,
    design: Design | None,
    review_depth: ReviewDepth = "low",
    on_review_progress: Progress | None = None,
):
    """The chat agent's tools, bound to this project's stores + design.

    A plain toolset so the same functions serve both the pydantic-ai agent (API
    keys) and a subscription CLI (through the MCP bridge).
    """
    from pydantic_ai.toolsets import FunctionToolset

    bom = BomStore.for_project(project_dir)
    memory = ProjectMemory.for_project(project_dir)
    toolset = FunctionToolset()

    def _bom_summary() -> str:
        rows = bom.list()
        if not rows:
            return "BOM is empty."
        refs = {r.id: ",".join(r.refdes) or r.id for r in rows}
        out = [f"BOM has {len(rows)} row(s):"]
        for r in rows:
            name = " ".join(x for x in (r.mpn, r.value if r.value != r.mpn else None) if x) or "?"
            where = ",".join(r.refdes) if r.refdes else "planned, not in schematic"
            if r.duplicate_of:
                where += "; maybe already " + " or ".join(f"[{i}] {refs.get(i, i)}" for i in r.duplicate_of)
            out.append(
                f"  [{r.id}] {name} x{r.qty} {r.footprint or ''} "
                f"({r.source}/{r.status}; {where})"
            )
        return "\n".join(out)

    def _reconcile_note(rec) -> str:
        notes = []
        if rec.merged:
            notes.append("merged planned rows into the schematic: "
                         + ", ".join(f"[{a}] -> [{b}]" for a, b in rec.merged))
        if rec.ambiguous:
            notes.append("unsure, settle with merge_bom_rows: "
                         + "; ".join(f"[{a}] could be {', '.join(f'[{c}]' for c in cs)}"
                                     for a, cs in rec.ambiguous.items()))
        if rec.unplaced:
            notes.append(f"{len(rec.unplaced)} planned row(s) not in the schematic yet")
        return (" " + "; ".join(notes) + ".") if notes else ""

    @toolset.tool_plain
    def get_design_summary() -> str:
        """Summarize the loaded schematic (component/net counts, footprints, values)."""
        return design_summary(design)

    @toolset.tool_plain
    def get_bom() -> str:
        """List the current BOM rows and their ids."""
        return _bom_summary()

    @toolset.tool_plain
    def fill_bom_from_schematic() -> str:
        """Populate the BOM from the placed components (grouped by value+footprint)."""
        if design is None:
            return "No design loaded — cannot fill the BOM."
        n = bom.fill_from_design(design)
        return f"Filled the BOM from the schematic: {n} grouped row(s).{_reconcile_note(bom.last_reconcile)}"

    @toolset.tool_plain
    def search_digikey(keywords: str, limit: int = 8, in_stock_only: bool = True) -> str:
        """Search DigiKey by keywords (part type + key specs, e.g. 'LDO 3.3V 500mA SOT-23').
        Returns real orderable parts with key specs, stock, price and lifecycle;
        obsolete and not-for-new-designs parts are left out."""
        from pcb_assistant.distributors.digikey import DigiKeyError, client_for, search_line, usable

        client = client_for(project_dir)
        if client is None:
            return "DigiKey isn't set up — the engineer can add it in Settings › Parts sources."
        limit = max(1, min(limit, 20))
        try:
            found = client.keyword_search(keywords, limit=min(50, limit * 3))
        except DigiKeyError as e:
            return f"DigiKey search failed: {e}"
        hits = [p for p in found if usable(p, in_stock_only)][:limit]
        if not hits:
            return f"No {'in-stock ' if in_stock_only else ''}active parts on DigiKey for '{keywords}'. Try broader words."
        return f"DigiKey results for '{keywords}':\n" + "\n".join(search_line(p) for p in hits)

    @toolset.tool_plain
    def digikey_part(mpn: str) -> str:
        """One part's full DigiKey record: every parameter, price breaks, stock,
        lifecycle, datasheet and product links."""
        from pcb_assistant.distributors.digikey import DigiKeyError, client_for, details_text

        client = client_for(project_dir)
        if client is None:
            return "DigiKey isn't set up — the engineer can add it in Settings › Parts sources."
        try:
            part = client.product_details(mpn)
        except DigiKeyError as e:
            return f"DigiKey lookup failed: {e}"
        return details_text(part) if part else f"DigiKey has no part '{mpn}'. Check the part number, or search_digikey."

    @toolset.tool_plain
    def research_parts(requirements: str) -> str:
        """Research candidate parts for a requirement, grounded in real datasheets.

        Reuses the board's existing footprints where possible. Returns candidates;
        call add_bom_row to put a chosen part on the BOM.
        """
        from pcb_assistant.reasoning.loop_a_parts import research_parts as _research

        hint = ""
        if design is not None:
            fps = sorted({c.footprint for c in design.components if c.footprint})
            if fps:
                hint = f"\nPrefer these footprints already used on the board: {', '.join(fps)}."
        try:
            report = _research(requirements + hint, model_spec=model_spec, project_dir=project_dir)
        except Exception as e:
            return f"research failed: {e}"
        lines = []
        for r in report.results:
            c = r.candidate
            offer = f" — {c.digikey}" if c.digikey else ""
            if r.datasheet_ok:
                lines.append(f"- {c.mpn} ({c.category}) — {c.why}{offer}; datasheet stored, readable "
                             f"with read_datasheet_pages('{c.mpn}', …)")
            else:
                lines.append(f"- {c.mpn}{offer}: ungrounded ({r.note})")
        return "Candidates:\n" + ("\n".join(lines) if lines else "(none)")

    @toolset.tool_plain
    def add_bom_row(
        mpn: str,
        value: str = "",
        footprint: str = "",
        why: str = "",
        datasheet_url: str = "",
        qty: int = 1,
    ) -> str:
        """Add a part to the BOM. If the schematic already places it, it merges into
        that row instead of duplicating it."""
        from pcb_assistant.bom.models import BomRow

        row = bom.add(
            BomRow(
                id="",
                mpn=mpn or None,
                value=value or None,
                footprint=footprint or None,
                why=why,
                datasheet_url=datasheet_url or None,
                qty=qty,
                source="llm",
            )
        )
        if mpn:
            from pcb_assistant.datasheets.store import promote_research

            promote_research(project_dir, mpn)
        rec = bom.reconcile()
        for src, into in rec.merged:
            if src == row.id:
                kept = bom.get(into)
                return (f"{mpn} is already on the board ({', '.join(kept.refdes)}); "
                        f"merged your details into row [{into}].")
        if row.id in rec.ambiguous:
            return (f"Added BOM row [{row.id}] {mpn}; it may already be "
                    f"{', '.join(f'[{c}]' for c in rec.ambiguous[row.id])}. merge_bom_rows if so.")
        return f"Added BOM row [{row.id}] {mpn}."

    @toolset.tool_plain
    def update_bom_row(
        id: str, mpn: str = "", why: str = "", status: str = "",
        value: str = "", footprint: str = "", qty: int = 0,
    ) -> str:
        """Update a BOM row's MPN, rationale, status (active|pinned|rejected), or a
        planned row's value, footprint or qty (schematic rows take those from the
        schematic)."""
        row = bom.get(id)
        if row is None:
            return f"no BOM row {id}"
        fields: dict = {}
        if mpn:
            fields["mpn"] = mpn
        if row.source != "schematic":
            fields.update({k: v for k, v in (("value", value), ("footprint", footprint)) if v})
            if qty > 0:
                fields["qty"] = qty
        if why:
            fields["why"] = why
        if status in ("active", "pinned", "rejected"):
            fields["status"] = status
        try:
            bom.update(id, **fields)
        except KeyError:
            return f"no BOM row {id}"
        return f"Updated BOM row [{id}]."

    @toolset.tool_plain
    def remove_bom_row(id: str) -> str:
        """Remove a BOM row by id."""
        bom.remove(id)
        return f"Removed BOM row [{id}]."

    @toolset.tool_plain
    def merge_bom_rows(source_id: str, into_id: str) -> str:
        """Merge duplicate BOM row `source_id` into `into_id` and delete the source.

        The kept row keeps its refdes, qty, value and footprint and takes over the
        source's MPN variant, rationale, datasheet, price and DigiKey facts where it
        has none. Merge a planned row into the schematic row that places it, or one
        planned duplicate into the other. A schematic row can't be the source.
        """
        try:
            kept = bom.merge(source_id, into_id)
        except KeyError as e:
            return f"no BOM row {e.args[0]}"
        except ValueError as e:
            return f"can't merge: {e}"
        return f"Merged [{source_id}] into [{into_id}] ({', '.join(kept.refdes) or kept.mpn or kept.value})."

    @toolset.tool_plain
    def keep_bom_row_separate(id: str) -> str:
        """Settle a "maybe" row as a different part from all its candidates, so
        fills stop suggesting them. Use when the planned part is a deliberate
        alternative, not the placed one."""
        try:
            bom.keep_separate(id)
        except KeyError:
            return f"no BOM row {id}"
        return f"Kept [{id}] as its own row."

    @toolset.tool_plain
    def propose_bom_fill(row_ids: list[str] | None = None) -> str:
        """Look BOM rows up on DigiKey (all active rows, or just `row_ids`) and
        propose orderable parts with prices, stock and lifecycle. Proposals wait
        for the engineer's approval in the BOM tab — this never changes the BOM."""
        from pcb_assistant.bom.fill import propose, summary
        from pcb_assistant.distributors.digikey import client_for

        if design is None:
            return "No design loaded."
        client = client_for(project_dir)
        if client is None:
            return "DigiKey isn't set up — the engineer can add it in Settings › Parts sources."
        out = propose(project_dir, design, client, row_ids)
        return (
            f"{sum(1 for p in out if p.offer)} of {len(out)} rows have a DigiKey proposal, "
            "waiting for approval in the BOM tab:\n" + summary(out)
        )

    def _run_and_store(findings, sources) -> str:
        """Merge into the project's findings by source (so the Findings tab shows
        what the chat produced) and render the non-dismissed ones for chat."""
        from pcb_assistant.findings.current import record_run
        from pcb_assistant.findings.mute import MuteStore

        record_run(project_dir, design, findings, sources)
        visible, _ = MuteStore.for_project(project_dir).split(findings)
        return _render_findings(visible)

    @toolset.tool_plain
    def run_check() -> str:
        """Free deterministic review: pattern library + KiCad ERC/DRC, cited. Board-killers first."""
        if design is None:
            return "No design loaded."
        from pcb_assistant.findings.current import RULE_SOURCES
        from pcb_assistant.reasoning.core import deterministic_review

        return _run_and_store(deterministic_review(design, project_dir=project_dir), RULE_SOURCES)

    def _kicad_tool(tool: str) -> str:
        from pcb_assistant.adapters import kicad_checks
        from pcb_assistant.findings.models import sort_findings

        if tool == "drc" and kicad_checks.find_project_pcb(project_dir) is None:
            return "No .kicad_pcb board file in this project yet — nothing to DRC."
        try:
            findings = getattr(kicad_checks, f"run_{tool}")(project_dir)
        except Exception as e:
            # Recorded, so the old results don't sit there looking current.
            _run_and_store([kicad_checks.not_run(tool, e)], {tool})
            return f"KiCad {tool.upper()} could not run: {e}"
        return _run_and_store(sort_findings(findings), {tool})

    @toolset.tool_plain
    def run_erc() -> str:
        """KiCad's built-in Electrical Rules Check on the schematic (free, deterministic)."""
        return _kicad_tool("erc")

    @toolset.tool_plain
    def run_drc() -> str:
        """KiCad's built-in Design Rules Check on the PCB layout, incl. schematic parity (free)."""
        return _kicad_tool("drc")

    @toolset.tool_plain
    def run_review(focus: str = "") -> str:
        """Full design review (patterns + KiCad ERC/DRC + LLM reviewers), cited and gated.

        Optional `focus` narrows it to one part (a single reviewer).
        """
        if design is None:
            return "No design loaded."
        from pcb_assistant.reasoning.core import review as _review

        findings = _review(
            design,
            model_spec=model_spec,
            focus=focus or None,
            depth=review_depth,
            project_dir=project_dir,
            progress=on_review_progress,
        )
        from pcb_assistant.findings.current import ALL_SOURCES, record_run
        from pcb_assistant.findings.mute import MuteStore
        from pcb_assistant.reasoning.review_team import scope_refs

        # A focused review only re-audits its parts; other parts' AI findings stay.
        scope = scope_refs(design, "board", focus) if focus else None
        record_run(
            project_dir, design, findings, ALL_SOURCES, model_spec,
            llm_scope=set(scope) if scope is not None else None,
        )
        visible, _ = MuteStore.for_project(project_dir).split(findings)
        return _render_team_findings(visible)

    @toolset.tool_plain
    def update_diagram(change_note: str) -> str:
        """Bring the project's block diagram up to date: regroup the schematic's parts
        into blocks, or (no schematic yet) sketch a proposed diagram from the BOM/memory.

        `change_note`: one short line on why — e.g. "first draft, all parts in" or
        "swapped U3 to AP2112K; 3V3 rail now LDO". Shown to the engineer.
        """
        from pcb_assistant.reasoning.diagram import NothingToDiagram, generate_diagram

        try:
            out = generate_diagram(
                project_dir, design, model_spec, note=change_note, skip_if_unchanged=True
            )
        except NothingToDiagram as e:
            return str(e)
        except Exception as e:
            return f"diagram failed: {e}"
        if out["unchanged"]:
            return "Diagram already current — the schematic, BOM parts and memory haven't changed since it was drawn."
        return f"Diagram updated: {change_note}\n{out['purpose']}"

    from pcb_assistant.datasheets.tools import DatasheetTools
    from pcb_assistant.providers import capability as _capability

    try:
        _pdf_ok = _capability(model_spec).supports_pdf
    except ValueError:
        _pdf_ok = False
    sheets = DatasheetTools(project_dir, design, supports_pdf=_pdf_ok)

    from pcb_assistant.analysis import circuit as _cm

    _cmap = _cm.build_circuit_map(design) if design is not None else None
    _no_design = "No schematic loaded — sync a project first."

    @toolset.tool_plain
    def explain_part(ref: str) -> str:
        """What a part does here and every pin's connection (with what else shares each net)."""
        if _cmap is None:
            return _no_design
        from pcb_assistant.analysis.understanding import explain_part as _explain, load

        return _explain(_cmap, load(project_dir, design), ref)

    @toolset.tool_plain
    def explain_net(name: str) -> str:
        """Why a net exists and every pin on it."""
        if _cmap is None:
            return _no_design
        from pcb_assistant.analysis.understanding import explain_net as _explain, load

        return _explain(_cmap, load(project_dir, design), name)

    @toolset.tool_plain
    def trace_between(a: str, b: str) -> str:
        """How two parts or nets connect: shared signal nets, or the parts between them."""
        return _cm.between(_cmap, a, b) if _cmap else _no_design

    @toolset.tool_plain
    def circuit_structures(kind: str = "") -> str:
        """Recognised structures: divider (with the voltage it sets), pull_up, pull_down,
        led_resistor, supply_caps (caps on each IC supply pin), series, floating_pin."""
        return _cm.describe_structures(_cmap, kind or None) if _cmap else _no_design

    @toolset.tool_plain
    def understand_board() -> str:
        """Work out what each block, part and net is for (one LLM call, cached until the
        schematic changes). Call before explaining the board's design intent."""
        if design is None:
            return _no_design
        from pcb_assistant.analysis.understanding import understand

        try:
            u = understand(project_dir, design, model_spec)
        except Exception as e:
            return f"couldn't build the board understanding: {e}"
        blocks = "\n".join(f"- {b.name}: {b.purpose} ({', '.join(b.refs)})" for b in u.blocks)
        return f"{u.summary}\nBlocks:\n{blocks}"

    @toolset.tool_plain
    def find_datasheet(part: str) -> str:
        """Get a part's datasheet into the project library (ref like 'U3' or a part number).

        Works for candidate parts that aren't on the board too. Downloads +
        validates it on first use; later calls are instant.
        """
        return sheets.find(part)

    @toolset.tool_plain
    def footprint_guide() -> str:
        """The spec format and rules for create_footprint. Call it before the
        first create_footprint of a chat."""
        from pcb_assistant.footprints.guide import GUIDE

        return GUIDE

    @toolset.tool_plain
    def get_footprint_spec(footprint: str = "") -> str:
        """The spec of a footprint Ohmen made (by name or proposal id), to change
        and propose again. With no argument: lists Ohmen's footprints."""
        from pcb_assistant.footprints import proposals

        if project_dir is None:
            return "No project is open."
        items = [p for p in proposals.FootprintStore(project_dir).list() if p.status != "rejected"]
        if not footprint.strip():
            if not items:
                return "Ohmen has made no footprints in this project."
            return "Ohmen's footprints:\n" + "\n".join(
                f"- [{p.id}] {p.name} for {p.part} ({p.status})" for p in items)
        key = footprint.strip().removeprefix(f"{proposals.LIB_NAME}:")
        hits = [p for p in items if key in (p.id, p.name)]
        if not hits:
            return f"No footprint '{footprint}' made by Ohmen here. Call with no argument to list them."
        p = hits[-1]  # the newest
        try:  # only what was set: the defaults would bury it
            from pydantic import TypeAdapter

            from pcb_assistant.footprints.spec import FootprintSpec

            spec = TypeAdapter(FootprintSpec).validate_python(p.spec).model_dump(exclude_defaults=True)
        except ValueError:  # made by an older Ohmen
            spec = p.spec
        return (f"[{p.id}] {p.name} for part '{p.part}' ({p.status}). Change the spec and call "
                f"create_footprint(part='{p.part}', spec=..., propose=True) with \"name\": \"{p.name}\" "
                f"to replace it.\nspec: {json.dumps({**spec, 'name': p.name})}")

    @toolset.tool_plain
    def get_symbol_pins(symbol: str = "") -> str:
        """A symbol's pins (number, name, type), to number a footprint's pads after
        it: a refdes on the schematic ('U3') or a symbol in the project's libraries
        ('MyLib:ESP32-MOD' or just the name). With no argument: lists the symbols."""
        from pcb_assistant.footprints import symbols

        found = symbols.find(project_dir, design, symbol) if symbol.strip() else None
        if found:
            return f"{found[0]}: {len(found[1])} pins\nnumber\tname\ttype\n{symbols.table(found[1])}"
        names = sorted(symbols.library(project_dir)) if project_dir is not None else []
        listed = ", ".join(names[:60]) + (" …" if len(names) > 60 else "")
        head = f"No symbol '{symbol}'. " if symbol.strip() else ""
        return head + (f"Symbols in the project: {listed}. A placed part is asked for by its refdes."
                       if names else "The project has no symbols of its own; a placed part is asked for by "
                                     "its refdes.")

    @toolset.tool_plain
    def create_footprint(part: str, spec: dict, propose: bool = False, despite_stock: bool = False) -> str:
        """The only way to make a KiCad footprint (.kicad_mod): never write the file
        yourself. Checks a package spec and, with propose=True, builds the footprint
        for the engineer to approve on a card; nothing is written until they accept.

        Call footprint_guide first: it has the spec format. propose=True when the
        engineer asked for the footprint; propose=False to only check the numbers
        and look for a stock match when you noticed the need yourself (then ask).
        despite_stock=True only when they want one generated although KiCad's
        library has a match.
        """
        from pydantic import TypeAdapter, ValidationError

        from pcb_assistant.footprints import proposals, stock, symbols
        from pcb_assistant.footprints.build import build
        from pcb_assistant.footprints.kicad_mod import to_sexpr
        from pcb_assistant.footprints.spec import FootprintSpec, Refused, check

        try:
            spec = TypeAdapter(FootprintSpec).validate_python(spec)
        except ValidationError as e:
            problems = [f"{'.'.join(str(x) for x in err['loc'])}: {err['msg']}" for err in e.errors()[:8]]
            return ("The spec doesn't fit the format (footprint_guide has it):\n- " + "\n- ".join(problems))
        errors, warnings = check(spec)
        if errors:
            return "The spec doesn't describe a real package — re-read the drawing:\n- " + "\n- ".join(errors)
        symbol = None
        if spec.symbol.strip():
            symbol = symbols.find(project_dir, design, spec.symbol)
            if symbol is None:
                return (f"No symbol '{spec.symbol}' on the schematic or in the project's libraries. "
                        f"get_symbol_pins lists what there is; or leave \"symbol\" out.")
        try:
            found = stock.matches(spec)
        except Exception:  # no KiCad install to look in
            found = []
        if spec.labels and spec.labels.from_symbol:
            if symbol is None:
                return "labels.from_symbol needs \"symbol\": say which symbol the pin names come from."
            named = {p.number: p.name for p in symbol[1] if p.name and p.number not in spec.labels.text}
            # kept in the spec, so it rebuilds the same without the symbol at hand
            spec = spec.model_copy(update={"labels": spec.labels.model_copy(update={"auto": named})})
        try:
            fp, built = build(spec, part)
        except Refused as e:
            return ("Not drawn as asked. Fix these and call again:\n- " + "\n- ".join(e.errors))
        pins = symbols.cross_check([p.number for p in fp.pads if p.number], symbol) if symbol else None
        versus = f"\nAgainst the symbol ({pins['status']}): {pins['detail']}" if pins else ""
        warnings = warnings + built
        notes = "".join(f"\n- {w}" for w in warnings)
        if not propose:
            have = (f"KiCad's library already has: {', '.join(found)}." if found
                    else "No matching footprint in KiCad's library.")
            return (f"Spec checks out. {have} Ask the engineer whether they want a footprint generated "
                    f"from the datasheet; call again with propose=True only if they say yes."
                    + versus + (f"\nWorth a second look:{notes}" if notes else ""))
        if found and not despite_stock:
            return (f"Nothing proposed: KiCad's library already has {', '.join(found)}. Give the engineer "
                    f"that name to assign on the symbol. Call again with despite_stock=True only if they "
                    f"still want one generated from the datasheet.")
        if project_dir is None:
            return "No project is open."
        p = proposals.propose(project_dir, part, spec, fp, to_sexpr(fp), warnings, found, symbol)
        extra = "".join(f"\n- {w}" for w in p.warnings)
        return (f"Footprint proposal [{p.id}] {p.name}: waiting for the engineer to accept it in the card "
                f"below; nothing is written until then. On accept it goes to {proposals.LIB_DIR} as "
                f"'{proposals.LIB_NAME}:{p.name}' for them to assign on the symbol."
                + (f"\nWarnings shown on the card:{extra}" if extra else "") + versus
                + "".join(f"\nRepaired: {f}" for f in p.fixes)
                + "".join(f"\nShown in red on the card: {r}" for r in p.risks)
                + f"\nKiCad read-back ({p.kicad_check.get('status')}): {p.kicad_check.get('detail')}")

    @toolset.tool_plain
    def fetch_document(url: str, name: str) -> str:
        """Download a PDF by https URL (an app note, reference design, or a datasheet
        find_datasheet couldn't locate) and keep it under `name` for
        search_datasheet / read_datasheet_pages."""
        return sheets.fetch_document(url, name)

    @toolset.tool_plain
    def search_datasheet(part: str, query: str) -> str:
        """Find the pages of a part's datasheet about something (a pin, a spec, a section)."""
        return sheets.search(part, query)

    @toolset.tool_plain
    def read_datasheet_pages(part: str, pages: list[int], as_pdf: bool = False):
        """Read up to 4 pages of a part's datasheet. Cite what you use as '<part> datasheet p.N'.

        as_pdf=True attaches the pages themselves — use it for tables, pinout
        drawings and graphs that don't survive text extraction.
        """
        return sheets.read(part, pages, as_pdf)

    @toolset.tool_plain
    def remember(note: str) -> str:
        """Record a durable fact about this project (intent, decision, constraint). Keep it terse."""
        dropped = memory.append(note)
        used = f"{len(memory.read().strip())}/{memory.max_chars} chars"
        if dropped:
            return f"Noted ({used}); notepad full, dropped {dropped} oldest note(s). Consider rewrite_notes()."
        return f"Noted ({used})."

    @toolset.tool_plain
    def rewrite_notes(markdown: str) -> str:
        """Replace the whole project notepad — merge duplicates, drop stale facts.
        Pass the full new text; anything past the char cap is cut."""
        memory.rewrite(markdown)
        return f"Notes rewritten ({len(memory.read().strip())}/{memory.max_chars} chars)."

    from pcb_assistant.agent import chat_visuals as _visuals

    try:
        _sees = _capability(model_spec).supports_vision
    except ValueError:
        _sees = False
    _previews = {"n": 0}

    @toolset.tool_plain
    def visual_guide() -> str:
        """How to write a visual (page rules, theme colors, the ohmen.sch schematic
        library). Call it before the first preview_visual of a chat."""
        from pcb_assistant.agent.visual_guide import GUIDE

        return GUIDE

    @toolset.tool_plain
    def preview_visual(html: str):
        """Render a visual's HTML page off-screen and get back a screenshot, its
        contentHeight and the console. Check it before show_visual; fix and
        preview again if something is off."""
        _previews["n"] += 1
        if _previews["n"] > _visuals.MAX_PREVIEWS:
            return "Preview limit reached for this turn: show it now with show_visual."
        try:
            out = _visuals.preview(html)
        except _visuals.PreviewUnavailable:
            return "Can't preview here (no desktop app): show it with your best estimate of its height."
        except Exception as e:
            return f"preview failed: {e}"
        lines = [f"contentHeight: {out['height']}px (pass it to show_visual)"]
        logs = [f"[{c.get('level')}] {c.get('text')}" for c in out["console"]][:20]
        lines.append("console:\n" + "\n".join(logs) if logs else "console: clean")
        text = "\n".join(lines)
        if not _sees or not out["png"]:
            return text + "\n(No screenshot: this model can't read images.)"
        from pydantic_ai import BinaryContent, ToolReturn

        return ToolReturn(return_value=text, content=[BinaryContent(data=out["png"], media_type="image/png")])

    @toolset.tool_plain
    def show_visual(html: str, title: str, height: int) -> str:
        """Show a finished visual in the chat, above your answer. `height` is the
        contentHeight preview_visual reported. Don't restate the page in prose."""
        if _previews["n"] == 0 and _visuals.preview_available():
            return "Preview it first with preview_visual(html), then pass its contentHeight here."
        try:
            vid = _visuals.save_visual(project_dir, html)
        except ValueError as e:
            return f"Not shown: {e}"
        h = max(_visuals.MIN_HEIGHT, min(_visuals.MAX_HEIGHT, int(height or 0)))
        title = " ".join((title or "Visual").split())[:120]
        return f"Visual shown [{vid}] {h}px: {title}"

    return toolset


def _render_findings(findings) -> str:
    if not findings:
        return "No findings."
    out = []
    for f in findings:
        head = f"{f.severity.upper()}"
        if f.component_ref:
            head += f" {f.component_ref}"
        out.append(f"- {head}: {f.title}" + (f" [cite: {f.citation}]" if f.citation else ""))
    return "\n".join(out)


def _render_team_findings(findings) -> str:
    """Findings grouped by who raised them (reviewer / KiCad / patterns), for the
    documenter. A finding raised by several reviewers is listed once, marked."""
    groups: dict[str, list[str]] = {}
    for f in findings:
        reviewers = [l.removeprefix("reviewer:") for l in f.labels if l.startswith("reviewer:")]
        key = (
            f"reviewer {reviewers[0]}" if reviewers
            else {"erc": "KiCad ERC", "drc": "KiCad DRC", "pattern": "pattern library"}.get(
                f.source, f.source
            )
        )
        line = _render_findings([f])
        if len(reviewers) > 1:
            line += f" (also flagged by: {', '.join(reviewers[1:])})"
        groups.setdefault(key, []).append(line)
    if not groups:
        return "No findings."
    return "\n\n".join(f"## {k}\n" + "\n".join(v) for k, v in groups.items())
