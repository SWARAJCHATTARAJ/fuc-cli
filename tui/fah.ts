import { select, isCancel, intro, outro } from "@clack/prompts";
import chalk from "chalk"
import { printBanner } from "./banner.ts";
import { startSession } from "../modes/session/repl.ts";
import { runTelegramMode } from "../modes/telegram";

/** Legacy `fuc-code fah` launcher: pick terminal or Telegram. */
export async function runWakeup() {
    printBanner();
    intro(chalk.bgHex('#ac9cc1').black(' FUC-CLI Engine '));

    const mode = await select({
        message:"Where would you like to run the agent?",
        options:[
            {value:"cli" , label:"💻 Terminal (Local)", hint: "interactive session"},
            {value:"telegram" , label:"📱 Telegram (Remote)"},
            {value:"exit" , label:"🚪 Exit"}
        ]
    });

    if(isCancel(mode) || mode === "exit"){
        outro(chalk.dim('Goodbye.'));
        return;
    }

    if(mode === "cli"){
        await startSession({ showBanner: false })
    }
    else if(mode === "telegram"){
        await runTelegramMode()
    }
}
