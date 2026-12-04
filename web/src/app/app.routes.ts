import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'app' },
  { path: 'app', loadComponent: () => import('./pages/home.page').then((m) => m.HomePage), title: 'مفتاح من سيارة آب' },
  { path: 'register', loadComponent: () => import('./pages/register.page').then((m) => m.RegisterPage), title: 'تسجيل الشركات | سيارة آب' },
  { path: 'register/classic', loadComponent: () => import('./pages/classic.page').then((m) => m.ClassicPage), title: 'التسجيل المعتاد | سيارة آب' },
  { path: 'miftah', loadComponent: () => import('./pages/miftah.page').then((m) => m.MiftahPage), title: 'سجّل مع مفتاح' },
  { path: 'portal', loadComponent: () => import('./pages/portal.page').then((m) => m.PortalPage), title: 'بوابة الشركات | مفتاح' },
  { path: 'metrics', loadComponent: () => import('./pages/metrics.page').then((m) => m.MetricsPage), title: 'قياس الرحلة | مفتاح' },
  { path: 'r', loadComponent: () => import('./pages/share.page').then((m) => m.SharePage), title: 'رفع مستند | سيارة آب' },
  { path: 'm', loadComponent: () => import('./pages/phone.page').then((m) => m.PhonePage), title: 'التصوير بالجوال | مفتاح' },
  { path: 'agent/handoffs', loadComponent: () => import('./pages/agent.page').then((m) => m.AgentPage), title: 'طلبات التحويل لموظف | مفتاح' },
  { path: 'reports/:id', loadComponent: () => import('./pages/report.page').then((m) => m.ReportPage), title: 'تقرير الوقود | مفتاح' },
  { path: 'r/confirm/:token', loadComponent: () => import('./pages/recipient.page').then((m) => m.RecipientPage), data: { mode: 'confirm' }, title: 'تأكيد استلام التقارير | سيارة آب' },
  { path: 'r/stop/:token', loadComponent: () => import('./pages/recipient.page').then((m) => m.RecipientPage), data: { mode: 'stop' }, title: 'إيقاف استلام التقرير | سيارة آب' },
  { path: 'i/:code', loadComponent: () => import('./referral/invite.page').then((m) => m.InvitePage), title: 'دعوة لسيارة آب | مفتاح' },
  { path: 'admin', loadComponent: () => import('./pages/admin.page').then((m) => m.AdminPage), title: 'بوابة الإدارة | مفتاح' },
  { path: 'dev/outbox', loadComponent: () => import('./pages/outbox.page').then((m) => m.OutboxPage), title: 'رسائل التقارير التجريبية | مفتاح' },
  { path: '**', redirectTo: 'register' },
];
