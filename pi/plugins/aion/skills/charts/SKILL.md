---
name: charts
description: Draw a chart (bar, line, pie, scatter) from data the user gives or from a file, and save it as an image or HTML file in the workspace. Use when the user asks for a graph, plot or visualization.
---

# Charts

Produce the chart as a file in the chat's workspace folder, then tell the user its name.

1. **Get the data.** If it is in a file, `read` the first lines to learn the columns. If the user typed it, put it in a small CSV file first so the work can be repeated.
2. **Choose the form.** Trend over time: line. Comparison between categories: bar. Share of a total with few parts: pie. Relation of two numbers: scatter. Say which one you chose and why in one sentence.
3. **Use the chat's Python.** `matplotlib` and `pandas` are already installed: write a short script and run it with `python` from `bash` (not `python3`, not the system Python), with paths written as `C:/Users/...`. Never install them again; for another package (for example `seaborn`) use `sandbox_install`, never `pip`. If Python is not available, write a self-contained SVG file by hand, which opens in any browser.
4. **Make it readable.** Title, labelled axes with units, a legend only if there is more than one series, no more than about 8 colors, values sorted when comparing categories.
5. **Save and report.** Save as `chart.png` or `chart.svg` in the working folder (a different name if it exists, never overwrite the user's files) and say where it is. To put a chart inside a Word, Excel or PowerPoint file of the user, follow the `office-documents` skill. Keep the script next to it, so the chart can be redone with new data.

Check the result: open the file with `read` if it is SVG, or at least confirm that it exists and is not empty.
