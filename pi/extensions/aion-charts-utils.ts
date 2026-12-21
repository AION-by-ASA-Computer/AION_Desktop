/**
 * Pure helpers of the `aion-charts` pi extension: validation and normalisation of the payload of
 * the `render_chart` tool.
 *
 * Role: the model passes loosely typed arguments; this module turns them into the `ChartPayload`
 * shape the chat UI draws inline (`ui/src/chat/components/SessionCharts.tsx`, type in
 * `ui/src/domain/sse/types.ts`). It is the TypeScript counterpart of AION Agents'
 * `src/chart_payload.py` (not copied: the public repo stays read-only), extended with `pie` and
 * `scatter`. It has no pi imports so it can be unit-tested (`ui/src/pi-extensions/`).
 *
 * Used by: `aion-charts.ts` (the tool), and by tests.
 */

/** Chart kinds the UI can draw. Keep in sync with `ChartPayload.chart_kind` and `ChartBody`. */
export const CHART_KINDS = ["line", "area", "bar", "pie", "scatter"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

/** Name of the tool; also listed in `PI_TOOLS` (`pi.rs`) and `ALWAYS_ALLOWED` (permissions). */
export const CHART_TOOL = "render_chart";

/** Row cap: the payload is kept in the session file and re-rendered on every reload. */
export const MAX_CHART_ROWS = 2000;
/** Longest title / axis label kept (UI truncates anyway; this bounds the persisted payload). */
const MAX_LABEL = 120;

/** Normalised payload sent to the UI (subset of `ChartPayload`, all optional keys omitted when unset). */
export interface ChartPayload {
	query: string;
	data: Array<Record<string, unknown>>;
	chart_kind: ChartKind;
	x_key: string;
	series_keys?: string[];
	stacked: boolean;
	y_label?: string;
	legend_off: boolean;
}

/** Raw arguments as declared by the tool schema. */
export interface ChartArgs {
	title?: string;
	chart_kind?: string;
	data?: unknown;
	x_key?: string;
	series_keys?: string[];
	stacked?: boolean;
	y_label?: string;
	legend_off?: boolean;
}

export type ChartResult = { ok: true; chart: ChartPayload } | { ok: false; error: string };

function cleanLabel(value: unknown): string | undefined {
	const s = typeof value === "string" ? value.trim() : "";
	return s ? s.slice(0, MAX_LABEL) : undefined;
}

/**
 * Validates the tool arguments and returns the payload to show, or an error message written for
 * the model (so it can fix the call and retry).
 *
 * Rules (why): rows must be flat objects because recharts reads `dataKey`s from them; an unknown
 * kind falls back to `line` instead of failing (same leniency as AION Agents); `x_key` missing
 * from the rows falls back to the first column so a near-miss still renders; scatter and pie need
 * numeric values, so rows without any numeric series are rejected with an explicit hint.
 */
export function normalizeChart(args: ChartArgs): ChartResult {
	const rows = Array.isArray(args.data) ? args.data : [];
	const data = rows
		.filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r))
		.slice(0, MAX_CHART_ROWS);
	if (data.length === 0) {
		return { ok: false, error: "`data` must be a non-empty array of objects, e.g. [{\"month\":\"Jan\",\"sales\":10}]." };
	}

	const requested = String(args.chart_kind ?? "line").trim().toLowerCase();
	const chart_kind: ChartKind = (CHART_KINDS as readonly string[]).includes(requested) ? (requested as ChartKind) : "line";

	// x_key: the category / x column. Falls back to the first column of the first row.
	const columns = Object.keys(data[0]);
	const wanted = cleanLabel(args.x_key);
	const x_key = wanted && columns.includes(wanted) ? wanted : (columns[0] ?? "index");

	// Series: requested ones that exist (and are not the x column); otherwise every other column.
	const others = columns.filter((c) => c !== x_key);
	const asked = (args.series_keys ?? []).map((s) => String(s).trim()).filter((s) => others.includes(s));
	const series = asked.length ? asked : others;
	if (series.length === 0) {
		return { ok: false, error: "Rows need at least one value column besides the x/category column." };
	}

	// Pie/scatter plot numbers: require the first series to hold at least one finite number.
	if (chart_kind === "pie" || chart_kind === "scatter") {
		const numeric = data.some((r) => typeof r[series[0]] === "number" && Number.isFinite(r[series[0]] as number));
		if (!numeric) {
			return { ok: false, error: `Series "${series[0]}" has no numeric values; ${chart_kind} charts need numbers.` };
		}
	}

	const chart: ChartPayload = {
		query: cleanLabel(args.title) ?? "",
		data,
		chart_kind,
		x_key,
		stacked: Boolean(args.stacked),
		legend_off: Boolean(args.legend_off),
	};
	if (asked.length) chart.series_keys = asked;
	const y_label = cleanLabel(args.y_label);
	if (y_label) chart.y_label = y_label;
	return { ok: true, chart };
}
