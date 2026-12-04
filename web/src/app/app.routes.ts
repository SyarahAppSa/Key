import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'register' },
  { path: 'register', loadComponent: () => import('./pages/register.page').then((m) => m.RegisterPage), title: 'تسجيل الشركات | سيارة آب' },
  { path: 'register/classic', loadComponent: () => import('./pages/classic.page').then((m) => m.ClassicPage), title: 'التسجيل المعتاد | سيارة آب' },
  { path: 'miftah', loadComponent: () => import('./pages/miftah.page').then((m) => m.MiftahPage), title: 'سجّل مع مفتاح' },
  { path: 'portal', loadComponent: () => import('./pages/portal.page').then((m) => m.PortalPage), title: 'بوابة الشركات | مفتاح' },
  { path: 'metrics', loadComponent: () => import('./pages/metrics.page').then((m) => m.MetricsPage), title: 'قياس الرحلة | مفتاح' },
  { path: '**', redirectTo: 'register' },
];
