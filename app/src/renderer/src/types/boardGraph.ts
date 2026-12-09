/* AUTO-GENERATED from the BoardGraph pydantic JSON-Schema. Do not edit. */

export type Mode = "as_wired" | "proposed";
export type Summary = string;
export type Id = string;
export type Name = string;
export type Purpose = string;
export type Kind = ("power" | "compute" | "analog" | "comms" | "ui" | "io" | "other") | null;
export type Zone = "power" | "signal";
/**
 * 'U6', or 'SW3A' for one unit of a part drawn per unit.
 */
export type Id1 = string;
/**
 * The whole part's refdes (empty for a proposed part with none).
 */
export type Ref = string;
export type Unit = string | null;
/**
 * Value or MPN, as the schematic has it.
 */
export type Label = string;
export type Kind1 = string;
/**
 * Drawn as a chip; passives are only counted.
 */
export type Key = boolean;
export type Purpose1 = string;
/**
 * Other blocks that also list this part.
 */
export type SharedWith = string[];
/**
 * The other units' part ids.
 */
export type Siblings = string[];
export type Parts = GraphPart[];
export type Blocks = GraphBlock[];
export type Id2 = string;
/**
 * Block id the signals come from.
 */
export type Source = string;
export type Target = string;
export type Label1 = string;
export type Protocol = string | null;
export type Nets = string[];
export type BothWays = boolean;
export type Links = GraphLink[];
export type Name1 = string;
export type Voltage = number | null;
export type SourceBlock = string | null;
/**
 * Part id whose tab the rail leaves from.
 */
export type SourcePart = string | null;
export type SourceKind = ("made" | "input" | "passed") | null;
/**
 * A passed-on rail's input: a rail or a connector.
 */
export type CameFrom = string | null;
/**
 * Blocks fed, drawn as flags.
 */
export type Loads = string[];
/**
 * Power-zone blocks fed by a drawn wire.
 */
export type Wired = string[];
/**
 * Every net drawn as this rail.
 */
export type Nets1 = string[];
export type Rails = GraphRail[];
/**
 * Markdown lines, source first.
 */
export type PowerPath = string[];
/**
 * Markdown lines, one per bus or signal.
 */
export type Signals = string[];
/**
 * Key parts the understanding doesn't place yet.
 */
export type Ungrouped = number;
/**
 * The understanding predates the current netlist.
 */
export type Stale = boolean;

export interface BoardGraph {
  mode?: Mode;
  summary?: Summary;
  blocks?: Blocks;
  links?: Links;
  rails?: Rails;
  power_path?: PowerPath;
  signals?: Signals;
  ungrouped?: Ungrouped;
  stale?: Stale;
  [k: string]: unknown;
}
export interface GraphBlock {
  id: Id;
  name: Name;
  purpose?: Purpose;
  kind?: Kind;
  zone?: Zone;
  parts?: Parts;
  [k: string]: unknown;
}
export interface GraphPart {
  id: Id1;
  ref: Ref;
  unit?: Unit;
  label: Label;
  kind: Kind1;
  key: Key;
  purpose?: Purpose1;
  shared_with?: SharedWith;
  siblings?: Siblings;
  [k: string]: unknown;
}
export interface GraphLink {
  id: Id2;
  source: Source;
  target: Target;
  label: Label1;
  protocol?: Protocol;
  nets?: Nets;
  both_ways?: BothWays;
  [k: string]: unknown;
}
export interface GraphRail {
  name: Name1;
  voltage?: Voltage;
  source_block?: SourceBlock;
  source_part?: SourcePart;
  source_kind?: SourceKind;
  came_from?: CameFrom;
  loads?: Loads;
  wired?: Wired;
  nets?: Nets1;
  [k: string]: unknown;
}
