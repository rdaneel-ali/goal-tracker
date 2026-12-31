import { Route, Routes } from 'react-router'
import { Layout } from './components/Layout.tsx'
import { ErrorPanel, Loading } from './components/ui.tsx'
import { useLoader } from './hooks/useLoader.ts'
import { api } from './lib/api.ts'
import { BucketPage } from './pages/BucketPage.tsx'
import { BucketsPage } from './pages/BucketsPage.tsx'
import { ConnectorsPage } from './pages/ConnectorsPage.tsx'
import { GoalFormPage } from './pages/GoalFormPage.tsx'
import { GoalPage } from './pages/GoalPage.tsx'
import { GoalsPage } from './pages/GoalsPage.tsx'
import { NotFoundPage } from './pages/NotFoundPage.tsx'
import { SettingsContext } from './settings-context.ts'

export function App() {
  const { state, reload } = useLoader(api.getSettings)
  if (state.status === 'loading') return <Loading />
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={reload} />
  return (
    <SettingsContext value={state.data}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<GoalsPage />} />
          <Route path="goals/new" element={<GoalFormPage />} />
          <Route path="goals/:goalId" element={<GoalPage />} />
          <Route path="goals/:goalId/edit" element={<GoalFormPage />} />
          <Route path="buckets" element={<BucketsPage />} />
          <Route path="buckets/:bucketId" element={<BucketPage />} />
          <Route path="connectors" element={<ConnectorsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </SettingsContext>
  )
}
