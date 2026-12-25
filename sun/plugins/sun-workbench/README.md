# SUN Workbench

Local, owner-authenticated workbench for SUN.

## Features

- **Shop** — 10 catalog entries with `Listed`, `Runs`, and `Verified` evidence levels from the SUN checker. FFmpeg, Git, and uv are installed from pinned releases after size/SHA-256 verification, extracted into SUN's managed folder, and fixture-tested locally before becoming Ready.
- **MCP** — curated availability report from `whtsel/sun-mcp-checker`; remote Microsoft Learn can be probed and installed into the SUN profile. Context7 is listed as a pinned package but local package installation is disabled in this build.
- **CLI tools** — detects FFmpeg and REA, records existing executable paths without executing them, and accepts custom native executable paths.
- **Context** — rebuildable archive under `SUN/Context` plus bounded model tools `sun_context_search` and `sun_context_read`; uses SUN's local SQLite session search index when available and falls back to archive search.
- **Learning** — evidence-first tasks, reviewed six-dimension patterns, a small locally trained MLP judgment model, held-out validation, independent transfer gates, and portable published skills. Owner review checkboxes gate pattern review, training, and promotion.

## Model access

- Learning tools: `sun_context_search`, `sun_context_read`, `sun_learning` (evidence and attempt grading only), and `sun_skill_pick` (published guidance plus the trained model's prediction).
- Pattern review, training, and promotion are available only through the Workbench UI, not through the model tool.

## Safety limits

All MCP and CLI actions that contact the network, install a connector, or change state require explicit confirmation in the UI. Model tools never install packages or promote learned skills. Availability is not a safety review. The tiny learned model is experimental and should not replace verification of real artifacts.
