import type { Request, Snapshot } from './schema.ts'

/** 显式启用的离线样本。固定日期与来源，绝不在实时请求失败时替补。 */
export async function fixtureForecast({ city, days }: Request): Promise<Snapshot> {
  if (!['上海', '上海市'].includes(city)) throw new Error('离线样例仅提供上海，请输入上海')
  const sample: [string, string, number, number, number, number][] = [
    ['晴间多云', 'partly', 9, 16, 10, 14], ['晴', 'sun', 8, 17, 0, 9],
    ['多云', 'cloud', 10, 15, 25, 18], ['小雨', 'rain', 7, 12, 85, 23],
    ['阵雨', 'rain', 6, 11, 65, 12], ['晴间多云', 'partly', 7, 14, 15, 10],
    ['晴', 'sun', 8, 16, 0, 7],
  ]
  return {
    city: '上海', timezone: 'Asia/Shanghai', source: '离线样例 · 非实时',
    updatedAt: '2026-12-13T00:00:00.000Z',
    days: sample.slice(0, days).map(([condition, icon, low, high, rain, wind], index) => ({
      date: `2026-12-${13 + index}`, condition, icon, low, high, rain, wind,
    })),
  }
}
