import React, { Suspense, lazy, useEffect, useState } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { AuthGuard } from './components/AuthGuard'
import { RoleGuard } from './components/RoleGuard'
import { useAuthStore } from './store/authStore'
import { getDefaultRoute } from './utils/permissions'

/** Mở app là vào đúng màn hình chính của vai trò. */
const HomeRedirect = () => {
  const role = useAuthStore(s => s.profile?.role)
  return <Navigate to={getDefaultRoute(role)} replace />
}
import { Layout } from './components/layout/Layout'
import { Login } from './pages/Login'
import { ConstructionProvider } from './contexts/ConstructionContext'

// Global fallback for full-page Suspense (public routes)
export const GlobalLoadingFallback = () => (
  <div className="flex items-center justify-center min-h-screen w-full bg-slate-50">
    <div className="w-8 h-8 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin"></div>
  </div>
);

// Safe lazy import wrapper to automatically recover from outdated deployment chunk hashes
const safeLazy = (importFn: () => Promise<any>) => {
  return lazy(async () => {
    try {
      const component = await importFn();
      sessionStorage.removeItem('retry_lazy_reload');
      return component;
    } catch (error: any) {
      console.warn("Outdated chunk detected, refreshing page automatically...", error);
      const isRefreshed = sessionStorage.getItem('retry_lazy_reload');
      if (!isRefreshed) {
        sessionStorage.setItem('retry_lazy_reload', 'true');
        if ('caches' in window) {
          try {
            const keys = await caches.keys();
            await Promise.all(keys.map(k => caches.delete(k)));
          } catch (e) {}
        }
        window.location.reload();
        return new Promise(() => {});
      }
      sessionStorage.removeItem('retry_lazy_reload');
      throw error;
    }
  });
};

// --- Lazy loaded components ---
const ClientView = safeLazy(() => import('./pages/client/ClientView').then(m => ({ default: m.ClientView })))
const ZaloBot = safeLazy(() => import('./pages/congtruong/ZaloBot').then(m => ({ default: m.ZaloBot })))
const CeoBrief = safeLazy(() => import('./pages/congtruong/CeoBrief').then(m => ({ default: m.CeoBrief })))
const TeamBoard = safeLazy(() => import('./pages/congtruong/TeamBoard').then(m => ({ default: m.TeamBoard })))
const PortfolioLanding = safeLazy(() => import('./pages/portfolio/PortfolioLanding').then(m => ({ default: m.PortfolioLanding })))
const AdminLayout = safeLazy(() => import('./pages/portfolio/admin/AdminLayout').then(m => ({ default: m.AdminLayout })))
const AdminProjects = safeLazy(() => import('./pages/portfolio/admin/AdminProjects').then(m => ({ default: m.AdminProjects })))
const AdminPricing = safeLazy(() => import('./pages/portfolio/admin/AdminPricing').then(m => ({ default: m.AdminPricing })))
const AdminWorkflow = safeLazy(() => import('./pages/portfolio/admin/AdminWorkflow').then(m => ({ default: m.AdminWorkflow })))
const AdminTeam = safeLazy(() => import('./pages/portfolio/admin/AdminTeam').then(m => ({ default: m.AdminTeam })))
const AdminCompany = safeLazy(() => import('./pages/portfolio/admin/AdminCompany').then(m => ({ default: m.AdminCompany })))
const AdminRates = safeLazy(() => import('./pages/portfolio/admin/AdminRates').then(m => ({ default: m.AdminRates })))
const AdminUsers = safeLazy(() => import('./pages/portfolio/admin/AdminUsers').then(m => ({ default: m.AdminUsers })))

const Dashboard = safeLazy(() => import('./pages/dashboard/Dashboard').then(m => ({ default: m.Dashboard })))
const Projects = safeLazy(() => import('./pages/projects/Projects').then(m => ({ default: m.Projects })))
const Tasks = safeLazy(() => import('./pages/tasks/Tasks').then(m => ({ default: m.Tasks })))
const Users = safeLazy(() => import('./pages/users/Users').then(m => ({ default: m.Users })))
const Profile = safeLazy(() => import('./pages/users/Profile').then(m => ({ default: m.Profile })))
const Gantt = safeLazy(() => import('./pages/gantt/Gantt').then(m => ({ default: m.Gantt })))
const History = safeLazy(() => import('./pages/history/History').then(m => ({ default: m.History })))
const Kanban = safeLazy(() => import('./pages/kanban/Kanban').then(m => ({ default: m.Kanban })))
const PrintSchedule = safeLazy(() => import('./pages/construction/PrintSchedule').then(m => ({ default: m.PrintSchedule })))
const Overview = safeLazy(() => import('./pages/dieuhanh/Overview').then(m => ({ default: m.Overview })))
const Schedule = safeLazy(() => import('./pages/schedule/Schedule').then(m => ({ default: m.Schedule })))
const SiteHome = safeLazy(() => import('./pages/congtruong/SiteHome').then(m => ({ default: m.SiteHome })))
const Construction = safeLazy(() => import('./pages/construction/Construction').then(m => ({ default: m.Construction })))
const Finance = safeLazy(() => import('./pages/finance/Finance').then(m => ({ default: m.Finance })))

const MyTasks = safeLazy(() => import('./pages/mytasks/MyTasks'))
const InteriorQuote = safeLazy(() => import('./pages/baogia/InteriorQuote'))
const TrainingHub = safeLazy(() => import('./pages/training/TrainingHub'))

function App() {
  // Right-click (or long-press on touch devices) any date input to copy its value —
  // native <input type="date"> doesn't support selecting/copying its displayed text normally.
  const [copyFeedback, setCopyFeedback] = useState<{ text: string; x: number; y: number } | null>(null)

  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target instanceof HTMLInputElement && target.type === 'date' && target.value) {
        e.preventDefault()
        const [year, month, day] = target.value.split('-')
        const formatted = `${day}/${month}/${year}`
        navigator.clipboard.writeText(formatted).then(() => {
          setCopyFeedback({ text: `Đã copy: ${formatted}`, x: e.clientX, y: e.clientY })
          setTimeout(() => setCopyFeedback(null), 1500)
        }).catch(() => {})
      }
    }
    document.addEventListener('contextmenu', handleContextMenu)
    return () => document.removeEventListener('contextmenu', handleContextMenu)
  }, [])

  return (
    <ConstructionProvider>
      {copyFeedback && (
        <div
          className="fixed z-[9999] px-3 py-1.5 bg-slate-900 text-white text-xs font-bold rounded-lg shadow-xl pointer-events-none animate-in fade-in zoom-in-95 duration-150"
          style={{ left: copyFeedback.x + 12, top: copyFeedback.y - 12 }}
        >
          {copyFeedback.text}
        </div>
      )}
      <Router>
        <Routes>
          {/* Public Route */}
          <Route path="/login" element={<Login />} />

          {/* Bản in tiến độ A3/A4 — cần đăng nhập, không có khung menu */}
          <Route path="/in-tien-do/:id" element={
            <AuthGuard>
              <Suspense fallback={<GlobalLoadingFallback />}>
                <PrintSchedule />
              </Suspense>
            </AuthGuard>
          } />

          {/* Public client landing page — NO auth required */}
          <Route path="/c/:token" element={
            <Suspense fallback={<GlobalLoadingFallback />}>
              <ClientView />
            </Suspense>
          } />
          
          {/* Bot Zalo: trạng thái + mã QR — cần đăng nhập (Admin/Quản lý) */}
          <Route path="/bot-zalo" element={
            <AuthGuard>
              <Suspense fallback={<GlobalLoadingFallback />}>
                <ZaloBot />
              </Suspense>
            </AuthGuard>
          } />

          {/* Báo cáo tối cho Admin — cần đăng nhập */}
          <Route path="/bao-cao-toi" element={
            <AuthGuard>
              <Suspense fallback={<GlobalLoadingFallback />}>
                <CeoBrief />
              </Suspense>
            </AuthGuard>
          } />

          {/* Trang lỗi cho đội thầu — link có ký, không cần đăng nhập */}
          <Route path="/d/:token" element={
            <Suspense fallback={<GlobalLoadingFallback />}>
              <TeamBoard />
            </Suspense>
          } />

          {/* Public Portfolio Landing page */}
          <Route path="/p/:token" element={
            <Suspense fallback={<GlobalLoadingFallback />}>
              <PortfolioLanding />
            </Suspense>
          } />

          {/* Link chính duy nhất — tạm thời bỏ yêu cầu token/PIN riêng từng
              khách để có 1 link công khai chung dùng ngay (isPreview=true
              bỏ qua bước fetch portfolio_shares + màn hình nhập PIN). */}
          <Route path="/p" element={
            <Suspense fallback={<GlobalLoadingFallback />}>
              <PortfolioLanding isPreview={true} />
            </Suspense>
          } />

          {/* Landing page admin — auth riêng (Supabase project "DQH MIROR"),
              KHÔNG dùng AuthGuard/RoleGuard của app chính */}
          <Route path="/landing-admin" element={
            <Suspense fallback={<GlobalLoadingFallback />}>
              <AdminLayout />
            </Suspense>
          }>
            <Route index element={<Navigate to="/landing-admin/projects" replace />} />
            <Route path="projects" element={<AdminProjects />} />
            <Route path="pricing" element={<AdminPricing />} />
            <Route path="workflow" element={<AdminWorkflow />} />
            <Route path="team" element={<AdminTeam />} />
            <Route path="company" element={<AdminCompany />} />
            <Route path="rates" element={<AdminRates />} />
            <Route path="users" element={<AdminUsers />} />
          </Route>

          {/* Protected Routes (Suspense handled inside Layout for nested routes) */}
          <Route path="/" element={<AuthGuard><RoleGuard><Layout /></RoleGuard></AuthGuard>}>
            <Route index element={<HomeRedirect />} />
            <Route path="dieu-hanh" element={<Overview />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="gantt" element={<Gantt />} />
            <Route path="kanban" element={<Kanban />} />
            <Route path="projects" element={<Projects />} />
            <Route path="tasks" element={<Tasks />} />
            <Route path="schedule" element={<Schedule />} />
            <Route path="users" element={<Users />} />
            <Route path="profile" element={<Profile />} />
            <Route path="history" element={<History />} />
            <Route path="construction" element={<Construction />} />
            <Route path="cong-truong" element={<SiteHome />} />
            <Route path="finance" element={<Finance />} />
            <Route path="mytasks" element={<MyTasks />} />
            <Route path="bao-gia" element={<InteriorQuote />} />
            <Route path="training" element={<TrainingHub />} />
            <Route path="portfolio" element={<PortfolioLanding isPreview={true} />} />
          </Route>

          {/* Catch all */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Router>
    </ConstructionProvider>
  )
}

export default App
