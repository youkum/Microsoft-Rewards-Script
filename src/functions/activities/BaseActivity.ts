import type { MicrosoftRewardsBot } from '../../index'

export abstract class BaseActivity {
    public executed = false
    protected readonly bot: MicrosoftRewardsBot

    constructor(bot: MicrosoftRewardsBot) {
        this.bot = bot
    }

    protected markExecuted(): void {
        this.executed = true
    }

    protected async prepareSubmit(beforeSubmit?: () => Promise<void>): Promise<void> {
        if (!this.executed) {
            await beforeSubmit?.()
            this.markExecuted()
        }
    }
}
