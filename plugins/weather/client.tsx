import { defineRenderer } from '../../src/client.ts'
import { forecast } from './schema.ts'
import { WeatherCard } from './WeatherCard.tsx'

export default defineRenderer({
  id: 'weather.forecast',
  schema: forecast,
  examples: [{ surfaceId: 'weather.forecast', queryTool: 'weather_query', say: '上海未来七天天气怎么样', args: { city: '上海', days: 7 } }],
  component: WeatherCard,
})
