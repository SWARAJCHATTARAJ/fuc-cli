import chalk from "chalk";

const SHADOW = chalk.hex("#37359e");
const FACE = chalk.hex("#ac9cc1").bold;

// Pre-rendered (figlet "ANSI Shadow") so the bundled/npm build doesn't need font files at runtime.
const BANNER = [
  "███████╗██╗   ██╗ ██████╗ ██████╗ ██████╗ ██████╗ ███████╗",
  "██╔════╝██║   ██║██╔════╝██╔════╝██╔═══██╗██╔══██╗██╔════╝",
  "█████╗  ██║   ██║██║     ██║     ██║   ██║██║  ██║█████╗",
  "██╔══╝  ██║   ██║██║     ██║     ██║   ██║██║  ██║██╔══╝",
  "██║     ╚██████╔╝╚██████╗╚██████╗╚██████╔╝██████╔╝███████╗",
  "╚═╝      ╚═════╝  ╚═════╝ ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝",
];

export function printBanner(): void {
  const width = Math.max(...BANNER.map((l) => l.length)) + 2;
  if (process.env.FUC_NO_BANNER === "1" || (process.stdout.columns || 80) < width + 2 || (process.stdout.rows || 40) < 30 || !process.stdout.isTTY) {
    // The welcome box already carries the name; just leave breathing room.
    console.log();
    return;
  }
  // Draw the shadow offset by two columns, then the face on top of it.
  for (const line of BANNER) console.log(SHADOW(("  " + line).padEnd(width)));
  process.stdout.write(`\x1b[${BANNER.length}A`);
  for (const line of BANNER) console.log(FACE(line.padEnd(width)));
  console.log();
}
