# Starting long-running programs

When asked to start a server, watcher or desktop app that should stay running,
use the shell tool with the LIGHTR_LAUNCH helper. Never wait for such a program
to exit in a foreground shell. Keep finite commands (builds, tests, installs,
one-shot scripts) in the foreground so their exit status is checked.

Pass the executable and arguments separately. Use the syntax of the active shell:

- Windows cmd: `"%LIGHTR_LAUNCH%" cmd.exe /d /c npm run dev`
- PowerShell: `& $env:LIGHTR_LAUNCH cmd.exe /d /c npm run dev`
- POSIX: `"$LIGHTR_LAUNCH" npm run dev`

For native executables pass the program directly, e.g. `"%LIGHTR_LAUNCH%" cargo run`.
If the helper is unavailable use a native background launch with stdin closed
and both output streams redirected to a log. Respect normal command approvals.

Report the returned PID and log path. Running does not imply ready. Check the
log tail and endpoint or process with bounded probes. If it exited, inspect the
log and report errors. Never retry a launch until checking for an existing instance.
For status use Get-Process or ps. Before stopping, verify the PID still belongs
to this launch. On request stop its tree with taskkill /PID <pid> /T on Windows
or signal the launch process group on POSIX. Do not stop unrelated processes.
