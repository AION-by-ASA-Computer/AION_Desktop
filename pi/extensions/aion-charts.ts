/**
 * aion-charts: the `render_chart` tool, which shows a chart inline in the chat.
 *
 * Role: AION Agents draws charts through a `charts` MCP tool whose result the backend turns into
 * an SSE `chart` event. The desktop has no Python backend, so the same effect is a pi tool: the
 * model passes the data, this extension validates it (`aion-charts-utils.ts`) and returns the
 * normalised payload in `details.chart`. `ui/src/data/adapters/pi/translate.ts` turns that into
 * the `chart` event the reducer already understands, and `ChartBlock` draws it. `details` is stored
 * in pi's session JSONL, so the chart can be rebuilt when the chat is reopened.
 *
 * The tool only renders (no file, network or process), so it is in the permission gate's
 * `ALWAYS_ALLOWED` and in `PI_TOOLS` (`src-tauri/src/pi.rs`). Loaded with `--extension`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CHART_KINDS, CHART_TOOL, MAX_CHART_ROWS, normalizeChart } from "./aion-charts-utils.ts";

export default function aionChartsExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: CHART_TOOL,
		label: "Chart",
		description:
			"Show an interactive chart inline in the chat (line, area, bar, pie or scatter). " +
			"Use it when the user asks for a graph or plot and the data is small and already aggregated. " +
			"For a chart saved as a file (image, to embed in a document) use the `charts` skill instead.",
		parameters: Type.Object({
			title: Type.String({ description: "Short chart title" }),
			chart_kind: Type.Union(
				CHART_KINDS.map((k) => Type.Literal(k)),
				{ description: "line/area: trends; bar: compare categories; pie: share of a total; scatter: two numeric variables" },
			),
			data: Type.Array(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Null()])), {
				description: `Flat rows, at most ${MAX_CHART_ROWS}, e.g. [{"month":"Jan","sales":10,"costs":7}]`,
			}),
			x_key: Type.Optional(Type.String({ description: "Column for the x axis / pie slice names (default: first column)" })),
			series_keys: Type.Optional(Type.Array(Type.String(), { description: "Value columns to plot (default: all others, max 8 are colored)" })),
			stacked: Type.Optional(Type.Boolean({ description: "Stack bar/area series" })),
			y_label: Type.Optional(Type.String({ description: "Y axis label with unit" })),
			legend_off: Type.Optional(Type.Boolean({ description: "Hide the legend" })),
		}),
		async execute(_toolCallId, params) {
			const result = normalizeChart(params);
			if (!result.ok) {
				return { content: [{ type: "text", text: result.error }], details: {}, isError: true };
			}
			// The model never sees the rows again: a short confirmation avoids echoing them in its context.
			return {
				content: [{ type: "text", text: `Chart "${result.chart.query}" (${result.chart.chart_kind}, ${result.chart.data.length} rows) is shown to the user. Do not repeat the data; comment on it briefly.` }],
				details: { chart: result.chart },
			};
		},
	});
}
