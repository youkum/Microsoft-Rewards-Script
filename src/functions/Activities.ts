import type { MicrosoftRewardsBot } from '../index'

import { DailySet } from './activities/rewards/DailySet'
import { MorePromotions } from './activities/rewards/MorePromotions'
import { PunchCards } from './activities/rewards/PunchCards'

import { DailyCheckIn } from './activities/app/DailyCheckIn'
import { ReadToEarn } from './activities/app/ReadToEarn'
import { AppReward } from './activities/app/AppReward'
import { AppPromotions } from './activities/app/AppPromotions'

import { UrlReward } from './activities/api/UrlReward'
import { ClaimBonusPoints } from './activities/api/ClaimBonusPoints'
import { EnsureStreakProtection } from './activities/api/EnsureStreakProtection'
import { ClaimReward } from './activities/api/ClaimReward'
import { ActivateSearchPerk } from './activities/api/ActivateSearchPerk'
import { VisualSearch } from './activities/visualSearch/VisualSearch'

import { Search as BrowserSearch } from './activities/search/BrowserSearch'
import { SearchOnBing as BrowserSearchOnBing } from './activities/search/BrowserSearchOnBing'

import { ApiSearch } from './activities/experimental/ApiSearch'
import { ApiSearchOnBing } from './activities/experimental/ApiSearchOnBing'
import { EdgeBrowsing } from './activities/experimental/EdgeBrowsing'

import type { Page } from 'patchright'
import type { BasePromotion, DashboardData } from '../interface/DashboardData'
import type { AppDashboardData, Promotion } from '../interface/AppDashBoardData'
import type { QuestChild } from '../browser/ReactFunc'

export default class Activities {
    private bot: MicrosoftRewardsBot

    constructor(bot: MicrosoftRewardsBot) {
        this.bot = bot
    }

    doSearch = async (page: Page, isMobile: boolean): Promise<number> => {
        if (this.bot.config.experimental.apiSearch) {
            return await new ApiSearch(this.bot).doSearch(isMobile)
        }
        return await new BrowserSearch(this.bot).doSearch(page, isMobile)
    }

    doBonusSearches = async (page: Page): Promise<number> => {
        if (this.bot.config.experimental.apiSearch) {
            return await new ApiSearch(this.bot).doBonusSearches()
        }
        return await new BrowserSearch(this.bot).doBonusSearches(page)
    }

    doSearchOnBing = async (
        promotion: BasePromotion,
        page: Page,
        beforeSubmit?: () => Promise<void>
    ): Promise<boolean> => {
        if (this.bot.config.experimental.apiSearchOnBing) {
            const searchOnBing = new ApiSearchOnBing(this.bot)
            await searchOnBing.doSearchOnBing(promotion, beforeSubmit)
            return searchOnBing.executed
        }
        const searchOnBing = new BrowserSearchOnBing(this.bot)
        await searchOnBing.doSearchOnBing(promotion, page, beforeSubmit)
        return searchOnBing.executed
    }

    doDailySet = async (data: DashboardData): Promise<boolean> => {
        const dailySet = new DailySet(this.bot)
        await dailySet.run(data)
        return dailySet.executed
    }

    doMorePromotions = async (data: DashboardData): Promise<boolean> => {
        const morePromotions = new MorePromotions(this.bot)
        await morePromotions.run(data)
        return morePromotions.executed
    }

    doPunchCardsMobile = async (data: DashboardData): Promise<boolean> => {
        const punchCards = new PunchCards(this.bot)
        await punchCards.runMobile(data)
        return punchCards.executed
    }

    doPunchCardsDesktop = async (): Promise<boolean> => {
        const punchCards = new PunchCards(this.bot)
        await punchCards.runDesktop()
        return punchCards.executed
    }

    doUrlReward = async (promotion: BasePromotion, beforeSubmit?: () => Promise<void>): Promise<boolean> => {
        const urlReward = new UrlReward(this.bot)
        await urlReward.doUrlReward(promotion, beforeSubmit)
        return urlReward.executed
    }

    doClaimBonusPoints = async (): Promise<void> => {
        const claimBonusPoints = new ClaimBonusPoints(this.bot)
        await claimBonusPoints.claimBonusPoints()
    }

    doEnsureStreakProtection = async (): Promise<void> => {
        const ensureStreakProtection = new EnsureStreakProtection(this.bot)
        await ensureStreakProtection.ensureStreakProtection()
    }

    doClaimReward = async (child: QuestChild, parentId: string): Promise<boolean> => {
        const claimReward = new ClaimReward(this.bot)
        await claimReward.claimReward(child, parentId)
        return claimReward.executed
    }

    doActivateSearchPerk = async (data: DashboardData): Promise<boolean> => {
        const activateSearchPerk = new ActivateSearchPerk(this.bot)
        await activateSearchPerk.activate(data)
        return activateSearchPerk.executed
    }

    doVisualSearch = async (data: DashboardData): Promise<number> => {
        const visualSearch = new VisualSearch(this.bot)
        return await visualSearch.doVisualSearch(data)
    }

    doAppReward = async (promotion: Promotion, beforeSubmit?: () => Promise<void>): Promise<boolean> => {
        const urlReward = new AppReward(this.bot)
        await urlReward.doAppReward(promotion, beforeSubmit)
        return urlReward.executed
    }

    doReadToEarn = async (): Promise<boolean> => {
        const readToEarn = new ReadToEarn(this.bot)
        await readToEarn.doReadToEarn()
        return readToEarn.executed
    }

    doDailyCheckIn = async (): Promise<boolean> => {
        const dailyCheckIn = new DailyCheckIn(this.bot)
        await dailyCheckIn.doDailyCheckIn()
        return dailyCheckIn.executed
    }

    doAppPromotions = async (data: AppDashboardData): Promise<boolean> => {
        const appPromotions = new AppPromotions(this.bot)
        await appPromotions.run(data)
        return appPromotions.executed
    }

    doEdgeBrowsing = async (data: DashboardData, signal?: AbortSignal): Promise<void> => {
        const edgeBrowsing = new EdgeBrowsing(this.bot)
        await edgeBrowsing.run(data, signal)
    }
}
