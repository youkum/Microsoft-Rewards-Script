import { URLs } from '../../../constants/urls'
import type { HttpRequestConfig } from '../../../util/Http'
import { randomUUID } from 'crypto'
import { BaseActivity } from '../BaseActivity'

interface CheckInResponse {
    code?: number
    response?: {
        balance?: number
        activity?: { p?: number; type?: number }
        isDuplicate?: boolean
    }
}

export class DailyCheckIn extends BaseActivity {
    private gainedPoints: number = 0

    private oldBalance: number = this.bot.userData.currentPoints

    public async doDailyCheckIn() {
        if (!this.bot.accessToken) {
            this.bot.logger.warn(this.bot.isMobile, 'DAILY-CHECK-IN', '跳过：应用访问令牌不可用，此活动需要它！')
            return
        }

        this.oldBalance = Number(this.bot.userData.currentPoints ?? 0)

        this.bot.logger.info(
            this.bot.isMobile,
            'DAILY-CHECK-IN',
            `开始每日签到 | geo=${this.bot.userData.geoLocale} | currentBalance=${this.oldBalance}`
        )

        try {
            this.markExecuted()
            const response = await this.submitDaily()
            if (response.status !== 200 || (response.data?.code !== undefined && response.data.code !== 0)) {
                throw new Error('签到请求被上游拒绝')
            }
            const payload = response.data?.response
            const awarded = payload?.activity?.p
            const isDuplicate = payload?.isDuplicate === true

            this.bot.logger.debug(
                this.bot.isMobile,
                'DAILY-CHECK-IN',
                `已收到每日签到响应 | status=${response.status} | activity.p=${awarded ?? '未知'} | isDuplicate=${isDuplicate}`
            )

            let newBalance = this.validBalance(payload?.balance)
            if (!isDuplicate && (newBalance === null || (newBalance <= this.oldBalance && (awarded ?? 0) > 0))) {
                newBalance = this.validBalance(await this.bot.browser.func.getCurrentPoints())
            }
            if (isDuplicate) {
                this.bot.logger.info(
                    this.bot.isMobile,
                    'DAILY-CHECK-IN',
                    `今日签到已完成 | isDuplicate=true | pointsGained=0 | currentBalance=${this.oldBalance}`
                )
                return
            }
            if (newBalance === null) throw new Error('签到后余额无法核实，到账状态未知')
            this.gainedPoints = newBalance - this.oldBalance

            this.bot.logger.debug(
                this.bot.isMobile,
                'DAILY-CHECK-IN',
                `每日签到后的积分变化 | type=103 | previousBalance=${this.oldBalance} | currentBalance=${newBalance} | pointsGained=${this.gainedPoints}`
            )

            if (this.gainedPoints > 0) {
                this.bot.userData.currentPoints = newBalance
                this.bot.userData.gainedPoints = (this.bot.userData.gainedPoints ?? 0) + this.gainedPoints

                this.bot.logger.info(
                    this.bot.isMobile,
                    'DAILY-CHECK-IN',
                    `每日签到完成 | type=103 | pointsGained=${this.gainedPoints} | currentBalance=${newBalance}`,
                    'green'
                )
            } else {
                throw new Error(`签到未确认到账 | activity.p=${awarded ?? '未知'} | currentBalance=${newBalance}`)
            }
        } catch (error) {
            this.bot.logger.error(
                this.bot.isMobile,
                'DAILY-CHECK-IN',
                `每日签到出错 | message=${error instanceof Error ? error.message : String(error)}`
            )
            throw error
        }
    }

    private validBalance(value: unknown): number | null {
        return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
    }

    private async submitDaily() {
        try {
            const jsonData = {
                risk_context: {},
                type: 103,
                channel: 'SAIOS',
                attributes: {},
                id: randomUUID(),
                amount: 1,
                country: this.bot.userData.geoLocale
            }

            this.bot.logger.debug(
                this.bot.isMobile,
                'DAILY-CHECK-IN',
                `正在准备每日签到载荷 | type=${jsonData.type} | id=${jsonData.id} | amount=${jsonData.amount} | country=${jsonData.country}`
            )

            const request: HttpRequestConfig = {
                url: URLs.platform.activities,
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${this.bot.accessToken}`,
                    'Content-Type': 'application/json',
                    Accept: '*/*',
                    'User-Agent':
                        'Mozilla/5.0 (iPad; CPU iPad OS 26_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/605.1.15 BingSapphire/33.4.440603001',
                    'X-Rewards-AppId': 'SAIOS/33.4.440603001',
                    'X-Rewards-PartnerId': 'startapp',
                    'X-Rewards-Country': this.bot.userData.geoLocale,
                    'X-Rewards-Language': this.bot.userData.langCode,
                    'X-Rewards-Flights': 'rwgobig',
                    'X-Rewards-IsMobile': 'true'
                },
                data: JSON.stringify(jsonData)
            }

            this.bot.logger.debug(
                this.bot.isMobile,
                'DAILY-CHECK-IN',
                `正在发送每日签到请求 | type=${jsonData.type} | url=${request.url}`
            )

            return this.bot.http.request<CheckInResponse>(request)
        } catch (error) {
            this.bot.logger.error(
                this.bot.isMobile,
                'DAILY-CHECK-IN',
                `submitDaily 出错 | message=${error instanceof Error ? error.message : String(error)}`
            )
            throw error
        }
    }
}
