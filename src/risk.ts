/** Commands that throw work away, end programs by force or act as administrator. */
const RISKY = [
  /\bgit\b.*\spush\b.*\s(--force(-with-lease|-if-includes)?\b|-\w*f|--delete\b|--mirror\b|\+\S)/,
  /\bgit\b.*\s(reset\b.*--hard|clean\b.*\s-\w*f|clean\b.*--force|branch\b.*\s-D|stash\s+(drop|clear)|filter-branch)/,
  /\bgit\b.*\s(checkout|restore)\s+(--\s+)?\.(\s|$)/,
  /\brm\b.*\s(-\w*[rRf]|--recursive|--force)/,
  /\bfind\b.*\s(-delete|-exec\s+rm)\b/,
  /\b(kill|pkill|killall)\b.*\s-(9|KILL|SIGKILL|s\s+(SIG)?KILL)\b/,
  /\b(sudo|doas|dd|mkfs(\.\w+)?|shred|diskutil\s+erase\w*)\s/,
  /\b(chmod|chown)\b.*\s(-\w*R|777)/,
  /\b(curl|wget|iwr|irm)\b.*\|\s*(sudo\s+)?(\w*sh|iex|python3?)\b/,
  /\b(remove-item|ri|rd|rmdir|del)\b.*\s(-r\w*|-fo\w*|\/s)\b/i,
  /\b(stop-process|taskkill)\b.*\s(-f\w*|\/f)\b/i,
  /\b(drop\s+(table|database)|truncate\s+table)\b/i,
];

export const isRisky = (command: string) =>
  command.replace(/[\\`]\n/g, " ").split("\n").some((line) => RISKY.some((r) => r.test(` ${line} `)));

/** The end of a command's output: at most 200 lines and 4,000 characters. */
export const lastPart = (output: string) => output.split("\n").slice(-200).join("\n").slice(-4000);
