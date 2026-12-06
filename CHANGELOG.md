# Changelog

OSOLogic **major versions** are named after bears — **Teddy (1.x) → Misha (2.0) → Grizzly → Kodiak
→ Polar → Ursa** — starting friendly and growing fiercer as the platform matures. Minor/patch
releases keep the current bear (this is Teddy 1.5.0).

This project adheres to [Semantic Versioning](https://semver.org). Dates are ISO-8601.

## [v1.5.0] — "Teddy" — 2026-12-05

### Web ladder editor (borrell-ladder)

- **`iec61131/ladder/engine/` — a dependency-free JS ladder engine.** The source model, the
  `borrell-ladder` JSON format, a compiler (correct series/parallel branch joins) and an
  allocation-free scan runtime (IEC timers/counters, subprograms with CALL/RET, periodic and
  first-scan POUs), plus IEC 61131-3 Structured Text export and an osoST-dialect emitter. One
  ladder interchangeable across OSOlogic, PlantManager and PLC4PC-NG. Includes a test suite
  (JSON round-trip, compiler, runtime behaviour, ST golden).
- **`iec61131/ladder/web/` — a web ladder editor.** An SVG editor that renders and edits the model
  (palette, place/erase/link, per-rung structure) with an **online simulation** (energised rungs in
  green) driven by the JS runtime, plus diagnostics, a variables/forcing view and ST.
- **Deploy chain.** `borrell-ladder → osoST Structured Text → P-code HEX + osodb bindings`, bundled
  as an `.osoproj`. New `/api/v1/ladder` routes (`save`, `compile`) in `sandbox/core/oso_core.py`
  run the emitter and the osoST compiler and register the project for `/projects/<id>/activate`.

## [v1.4.0] — "Teddy" — 2026-09-03

### Hard-real-time MCU tier (Tier 0)

- **`firmware/osodb-mcu/` — the microcontroller face of OSOlogic.** A portable,
  allocation-free **`osodb-embedded`** tag store runs the control loop cycle-exact on an MCU
  (or a Linux SBC) and **federates** its tags with the network hub. This is the hard-real-time
  tier below the Linux firm-real-time CE. Includes a PID primitive (anti-windup), a
  deterministic scan step, and a portable `PUB`/`SET` federation protocol.
- **Board profiles — adapt to any board fast.** Describe a board once in a small
  `boards/<name>.board.yaml` (pins, peripherals, the tag each maps to, control loops) and
  `tools/boardgen.py` generates `board_map.c` (bindings + PID loops) calling only `hal.h`.
  Porting to new hardware is a profile plus one `hal_*.c` — the control core never changes.
  The assistant can generate the profile from a datasheet.
- **Included templates** (like the Arduino IDE's examples): `TEMPLATE`, `rp2040_demo`,
  `esp32_demo`, `arduino_giga`, `raspberry_pi`, `orange_pi`. The same profile mechanism runs on
  MCUs (Zephyr primary, FreeRTOS port) and Linux SBCs (libgpiod).
- **Desktop simulator** (`make host`) runs the exact MCU code with a mock HAL and a toy plant —
  the PID closed loop converges to set-point with no hardware — plus a unit test (`make test`).
- **Docs:** [`docs/mcu-board-profiles.md`](docs/mcu-board-profiles.md).

> Reference platform: a single RK3576-class board covers all tiers — Linux (A72/A53,
> PREEMPT_RT), an on-chip Cortex-M0 for hard-RT via the RTOS, a 6-TOPS NPU for edge AI, and
> CAN-FD + PCIe (for a Hailo vision accelerator). The AI suite (LLM code generation for
> ST/Ladder and any language via MCP, AI-improved PID, signal filtering, predictive
> maintenance, YOLO/Hailo vision) is on the roadmap.

## [v1.3.3] — "Teddy" — 2026-09-02

- **osquery now exposes three tables, not one.** Alongside `oso_tags`, the read-only snapshot
  and its ATC config now also expose **`oso_alarms`** (currently active alarms — rule, tag,
  severity, threshold, value, since, acked) and **`oso_history`** (the historian trend buffer —
  tag, t, value). Alarms and trends become queryable with plain SQL and joinable with the host
  tables, exactly like tags. `oso_history` is capped per tag by `OSO_OSQUERY_HIST_CAP`
  (default 300). The osquery admin page and packaging docs cover all three.

## [v1.3.2] — "Teddy" — 2026-08-06

Sandbox first-run and live-UI fixes (thanks **@diegojborrell**, #10):

- **`docker compose up --build` works out of the box again.** The `nodered/node-red:4` tag no
  longer resolves upstream (pinned to `4.1`), a nested `:ro` bind mount that runc couldn't create
  is gone, and the sandbox DB is mapped to host **`:3307`** to avoid clashing with a MySQL/MariaDB
  already on `:3306`.
- **Node-RED first boot installs the whole palette.** The reference flows use node types
  (`mysql`, `mysql2`, `e-mail`, `telegram`) that weren't declared in `ui/node-red/package.json`,
  so Node-RED opened with a "Flows stopped due to missing node type" banner — now declared.
- **I/O Tags is live.** A minimal, dependency-free **WebSocket** server on the core
  (`ws://…/ws`) pushes tag changes; the page gains grouping, an *Updated* column, a working edit
  pencil for dotted tag ids, a type filter that matches the real `data_type`, and a boolean toggle
  that stages until confirmed. `PUT /tags/{id}` now returns the actually-applied value.
- **Database panel status fixed.** `_db_test()`'s DSN parser only recognized dotted-IPv4 hosts, so
  it reported a false "connection refused" against its own default (`host=db …`).

## [v1.3.1] — "Teddy" — 2026-07-31

- **osquery — host metrics → tags (the reverse bridge).** Host metrics (CPU load, memory, disk,
  process and listening-port counts, uptime) can now be pulled **into** osodb as `osq.*` tags —
  first-class tags usable by alarms, the HMI, the historian and any gateway, exactly like a
  sensor. Uses osquery when installed, else `/proc`. On demand via the osquery module / TUI /
  `POST /osquery/metrics`, or continuously with `OSO_OSQUERY_METRICS=1`. The `osq.*` tags also
  flow into the `oso_tags` snapshot, closing the loop.
- **Admin UI consolidated on the webmin-oso style.** The Runtime module was the last page still
  carrying PatternFly class names (and a Font Awesome icon that rendered blank without the
  library); it is now pure semantic markup in the shared design system, matching the other admin
  modules. No cockpit page depends on external PatternFly/Font Awesome any more.

## [v1.3.0] — "Teddy" — 2026-07-31

Still Teddy. Three modules land — observability, a real soft-PLC bind, and a deploy helper:

### osquery — query your tags with SQL
- **`oso_tags` as an osquery table.** A background exporter snapshots every tag into a
  standalone **read-only SQLite** file that osquery reads via Auto Table Construction (ATC),
  so you can `SELECT … FROM oso_tags` and **join** it against host tables (`processes`,
  `listening_ports`, `interface_addresses`). Because it is a separate snapshot, queries never
  contend with the real-time scan loop. New **osquery** admin module (status, live query
  runner, one-click ATC install), `GET /osquery` + `POST /osquery/{export,query,atc}`, and an
  `oso-config` TUI menu. This is the Community-Edition path (Option C); Enterprise ships a
  live, ACL-enforced Thrift extension.

### Runtime — the soft-PLC bind actually opens the port
- **Binding a gateway now connects real I/O.** Serial bindings open the device (with baud from
  `params`); network bindings connect to the endpoint — reporting `open` / `error` / `bound`
  with detail, holding the handle open, and releasing it on unbind or re-bind. Previously the
  binding was only recorded.
- **Simulation parameters panel.** Tunable `speed`, `noise`, and per-profile `sine`/`ramp`
  shape (base/amplitude/period), applied live to the scan loop — in the web Runtime module and
  the TUI.

### Deployment — `oso-deploy`
- **One helper for the database and the core.** `oso-deploy db docker` brings up MariaDB in a
  container and creates/loads `osodb`; `oso-deploy db local` does the same against a bare-metal
  MariaDB — both converge on an identical result and print the `OSO_DB_*` env. `oso-deploy
  dockerize` / `baremetal` convert the core itself between a compose file and a systemd unit;
  `oso-deploy status` reports what is installed, reachable and running where.

### Docs
- **CE/Enterprise line reconciled** further — the MariaDB backend is the default (not "PRO").

## [v1.2.2] — "Teddy" — 2026-07-14

Docs & positioning (no code changes):

- **Real-time is now positioned by tier, honestly** — hard real-time on microcontrollers (Baby Bear),
  firm real-time on Linux via PREEMPT_RT (the CE default), and a validated deterministic tier
  (isolated cores + lock-free shared memory, TSN) as an Enterprise add-on — rather than implying
  hard real-time on Linux.
- **CE/Enterprise line clarified** — the C++ real-time core is Community Edition (AGPL-3.0); the RT
  mechanism is open, only validated/specialized deterministic add-ons are Enterprise.
- **Connectivity matrix** gains an *Industrial fieldbus & deterministic networking* section
  (IO-Link, EtherCAT/PROFINET/EtherNet-IP, TSN).

## [v1.2.1] — "Teddy" — 2026-07-10

Bug-fix release — the first-run experience reported against 1.2:

- **oso-setup no longer exits silently** (#8). Under `set -e`, whiptail/dialog boxes taller than the
  terminal returned non-zero and aborted the wizard just before install, tearing down the UI. Boxes
  are now clamped to the terminal, an error trap reports where it stopped, and Cancel/Esc exits
  cleanly.
- **Node-RED is provisioned out of the box** (#7). First boot now imports the reference flows (whose
  TON/TOF blocks are subflows) and installs the palette (mysql-config + Dashboard 2.0) — no manual
  Manage-Palette/import.
- **UI host resolved dynamically** (#6). Node-RED launch tiles no longer hardcode `localhost`, so the
  sandbox works when opened from another machine.
- **Webmin flavour button no longer dead-ends** (#9). Reframed as an optional/roadmap integration with
  working links; the fake `oso-setup webmin` install steps are gone.

## [v1.2.0] — "Teddy" — 2026-07-09

Still Teddy (the whole 1.x line). Everything in 1.1, plus:

### Runtime — Simulation ↔ Soft-PLC
- **Runtime mode.** The same install now either drives a **simulated plant** (the scan loop
  fabricates sensor values, for a hardware-free try-out) or runs as a **soft-PLC bound to real
  I/O** — tag values come from drivers/gateways wired to physical ports; the loop stops
  fabricating. `GET /runtime`, `/runtime/ports` (serial lines + network interfaces), and
  `POST /runtime/{mode,sim,bind,unbind}`, with the mode switch and a gateway↔port binding table
  in the web Runtime module and the `oso-config` TUI.

### Devices — a loadable driver catalog
- **File-defined drivers**, loaded at runtime rather than compiled into the core: generic,
  customizable transports (Modbus RTU/TCP, CANopen, OPC-UA, RS-232/422/485, REST) plus a catalog
  stripped from real-world integrations (~1,469 indexed). Load/unload wires a driver's tags
  straight into osodb; a loaded driver **is** a gateway instance.
- **Supported-devices page** (admin UI and osologic.com): Native · Generic/customizable · OSOlogic
  hardware (coming soon) · Vendor · Community · Protocol builder.

### Install & docs
- **Reconciled the install story** — a clearly separated *Try in Docker* (sandbox, simulated plant)
  vs *Install on hardware* (`oso-setup` / `install_OsoLogic.sh`) path, the one-command `get.sh`
  offered up front, and the `oso-setup`-not-on-PATH-after-a-clone gotcha fixed across README,
  `packaging/INSTALL.md` and the deployment guides.
- The **Database** module now reflects the real active backend instead of a hardcoded default.

### Look & feel
- Default accent is now **orange** across the admin UI and the website.

## [v1.1.0] — "Teddy" — 2026-07-05

Codenames track major versions — Teddy is the whole 1.x line (Misha will be 2.0). This is Teddy 1.1;
everything in 1.0 Beta, plus:

### IEC 61131-3
- **Structured Text — Milestone 4 complete.** The pure-Python compiler (`ostc`) now runs casts and
  mixed INT/REAL arithmetic, explicit IEC conversions, arrays (global/local, multi-dim, non-zero
  bounds), and strings (const pool, comparison, IEC single-quotes) on the VM — verified end-to-end.

### osodb — pluggable database backends
- One `SqlAdapter` over `ISqlConn` + `SqlDialect`, so backends differ only in a driver and a dialect:
  **SQLite** (tested), **PostgreSQL** (native libpq), and an **MCU engine** — SQLite + MariaDB
  emulation for MCUs with a filesystem, plus a **fixed-size, allocation-free bare-metal store** for
  microcontrollers with none. All the SQL paths are ACL-enforced and unit-tested (ctest).
- The engine choice is a deployment decision, not a performance one: osodb owns the real-time path,
  so the store works without MariaDB's MEMORY tables.

### Admin & UX
- New config modules, each with an exquisite web UI **and** an ncurses TUI (`packaging/oso-config`):
  **SSH**, **oso-cron** scheduler, **Date & Time** (NTP client + server), **osowatchdog** (service/
  process monitor), and **Database** (backend/DSN selector).
- **Global search** across DB, config, real-time, historian, hardware, alarms and logs — one box,
  grouped results, keyboard navigation, reachable from every page.
- **Navigation** — breadcrumbs, related-app links, and a Home/Admin bar on every page.

## [v1.0.0-beta.1] — "Teddy" — 2026-07-05

The first tagged release. A functional base — the real-time PLC core, `osodb`, gateways, APIs,
IEC 61131-3 toolchain and web UI — already running on BorrellPLC devices.

### Core & data
- **osodb** in-memory tag hub (C++) with a MariaDB write-through/write-back adapter, and a C
  binding so the runtime reaches it natively — ACL by the tag's own `Access`.
- x86_64 **sandbox** reference core (`sandbox/`) + one-command bring-up.

### IEC 61131-3 (Ladder + Structured Text)
- **osoLadder** editor: IEC coils, tag browser / device selectors, full **simulation** (contacts,
  coils, timers, counters, math/compare, **PID**, power-flow), **parallel branches**, **sub-ladders**
  (POU manager + CALL), a **step debugger**, and a **whole-project ST viewer**.
- **osoST**: Java (STLite, authoritative) **and** a pure-Python compiler (`ostc`) now retargeted to
  the C VM — the no-Java backend produces bytecode that **runs on `osoruntime`** (globals, typed
  ops, jumps, procedures/functions with frames, traps, osodb tag I/O with ACL).
- **Ladder → ST → P-code → runtime → osodb (ACL) → MariaDB** verified end-to-end.

### Connectivity
- Native Modbus RTU/TCP, OPC-UA (server), MQTT, SPI; REST + WebSocket, MCP, Node-RED.
- **Driver model** (RFC 0002): file-defined drivers; a tool to *strip* Home Assistant integrations
  into drivers; Protocol builder (RFC 0001).

### Admin (web UI + ncurses TUI)
- **SSH configurator** (secure by default), **oso-cron** scheduler (with a clock), **Date & Time**
  (timezone, NTP client + server), plus Logs, Alarms, Historian, Users & Roles, Firewall, fail2ban,
  Script editor, Home Assistant. Terminal fallback via `packaging/oso-config`.

### Content
- Website (osologic.com), the **Build cool things** guide, and an Arduino-style **example library**
  (`examples/`) — Blink LED upward across Ladder, ST, scripts, SQL, REST, Node-RED, dashboards and
  custom drivers.

> Beta: interfaces may still change before **v1.0.0** ("Misha"). Feedback and contributions welcome.

[v1.0.0-beta.1]: https://github.com/OSOlogic/platform/releases/tag/v1.0.0-beta.1
