import { BaseActivity } from '../BaseActivity'
import type { AppDashboardData } from '../../../interface/AppDashBoardData'

export class AppPromotions extends BaseActivity {
    public async run(data: AppDashboardData): Promise<void> {
        const pending = data.response.promotions.filter(promotion => {
            const attributes = promotion.attributes
            return (
                attributes['complete']?.toLowerCase() === 'false' &&
                Boolean(attributes['offerid']) &&
                attributes['type'] === 'sapphire'
            )
        })

        if (!pending.length) {
            this.bot.logger.info(this.bot.isMobile, 'APP-PROMOTIONS', '所有"应用推广"项目已完成')
            return
        }

        if (!this.bot.accessToken) {
            this.bot.logger.warn(this.bot.isMobile, 'APP-PROMOTIONS', '跳过：应用访问令牌不可用，此活动需要它！')
            return
        }

        this.bot.logger.info(
            this.bot.isMobile,
            'APP-PROMOTIONS',
            `开始解决"应用推广"项目 | remaining=${pending.length}`
        )
        for (const promotion of pending) {
            await this.bot.activities.doAppReward(promotion, async () => {
                if (this.executed) {
                    await this.bot.utils.wait(this.bot.utils.randomDelay(5000, 15000))
                }
                this.markExecuted()
            })
        }
        this.bot.logger.info(this.bot.isMobile, 'APP-PROMOTIONS', '"应用推广"项目处理完毕')
    }
}
