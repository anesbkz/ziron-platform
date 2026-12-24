import React from 'react';
import { I18nProvider, useI18n } from '@/context/I18nContext';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { PublicShell } from '@/components/shells/PublicShell';
import { AdminShell } from '@/components/shells/AdminShell';
import { CustomerAppShell } from '@/components/shells/CustomerAppShell';

// Public pages
import { HomePage } from '@/pages/HomePage';
import { ZironProductPage } from '@/pages/ZironProductPage';
import { ProgramPage } from '@/pages/ProgramPage';
import { SciencePage } from '@/pages/SciencePage';
import { QualityPage } from '@/pages/QualityPage';
import { VerifyPage } from '@/pages/VerifyPage';
import { ShopPage } from '@/pages/ShopPage';
import { AboutPage } from '@/pages/AboutPage';
import { RestartPage } from '@/pages/RestartPage';
import { RestartFundPage } from '@/pages/RestartFundPage';
import { FaqPage } from '@/pages/FaqPage';
import { LoginPage } from '@/pages/LoginPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { CommunityPage } from '@/pages/CommunityPage';
import { SchoolPage } from '@/pages/SchoolPage';
import { CertificateVerificationPage } from '@/pages/public/CertificateVerificationPage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { SeoHead } from '@/components/seo/SeoHead';
import { PUBLIC_SEO_CONFIGS } from '@/lib/seo/config';
import {
  generateOrganizationSchema,
  generateWebSiteSchema,
  generateProductsSchema,
  generateFaqSchema,
  generateBreadcrumbSchema,
} from '@/lib/seo/schemaGenerators';

// Authenticated app pages
import { DashboardPage } from '@/pages/app/DashboardPage';
import { JourneyPage } from '@/pages/app/JourneyPage';
import { ProductsPage } from '@/pages/app/ProductsPage';
import { CustomerOrdersPage } from '@/pages/app/CustomerOrdersPage';
import { ActivateProductPage } from '@/pages/app/ActivateProductPage';
import { ProfilePage } from '@/pages/app/ProfilePage';
import { AppCommunityPage } from '@/pages/app/AppCommunityPage';
import { AppSchoolPage } from '@/pages/app/AppSchoolPage';
import { AppRestartPage } from '@/pages/app/AppRestartPage';
import { RewardsPage } from '@/pages/app/RewardsPage';
import { CertificatesPage } from '@/pages/app/CertificatesPage';
import { CustomerRouteGuard } from '@/components/guards/CustomerRouteGuard';

// Admin pages
import { AdminDashboardPage } from '@/pages/admin/AdminDashboardPage';
import { AdminSchoolPage } from '@/pages/admin/AdminSchoolPage';
import { AdminCommunityPage } from '@/pages/admin/AdminCommunityPage';
import { AdminUsersPage } from '@/pages/admin/AdminUsersPage';
import { AdminRolesPage } from '@/pages/admin/AdminRolesPage';
import { AdminAuditPage } from '@/pages/admin/AdminAuditPage';
import { AdminCmsPage } from '@/pages/admin/AdminCmsPage';
import { AdminProductsPage } from '@/pages/admin/AdminProductsPage';
import { AdminOrdersPage } from '@/pages/admin/AdminOrdersPage';
import { AdminCodesPage } from '@/pages/admin/AdminCodesPage';
import { AdminCertificatesPage } from '@/pages/admin/AdminCertificatesPage';
import { AdminPlaceholderPage } from '@/pages/admin/AdminPlaceholderPage';
import { AdminRouteGuard } from '@/components/guards/AdminRouteGuard';

function RouterOutlet() {
  const { route, locale, content } = useI18n();
  const { user } = useAuth();

  // ZIRON Restart Fund route (/restart/fund and /app/restart/fund)
  if (route === 'restart/fund' || route === 'app/restart/fund') {
    const neutralTitle = `${content.nav.restartFund || 'Restart Fund'} | ZIRON`;
    const isPrivateAlias = route === 'app/restart/fund';
    const fundSeoNode = isPrivateAlias ? (
      <SeoHead noindex title={neutralTitle} />
    ) : (
      <SeoHead
        title={neutralTitle}
        ogType="website"
        route="restart/fund"
        locale={locale}
        structuredData={generateBreadcrumbSchema('restart/fund', neutralTitle, locale)}
      />
    );

    if (user) {
      return (
        <CustomerAppShell>
          {fundSeoNode}
          <RestartFundPage />
        </CustomerAppShell>
      );
    }
    return (
      <PublicShell>
        {fundSeoNode}
        <RestartFundPage />
      </PublicShell>
    );
  }

  // Admin routes routed through AdminShell
  if (route.startsWith('admin')) {
    let adminContent: React.ReactNode;
    if (route.startsWith('admin/orders/')) {
      const orderId = route.substring('admin/orders/'.length);
      adminContent = (
        <AdminRouteGuard requiredPermission="MANAGE_ORDERS">
          <AdminOrdersPage orderId={orderId} />
        </AdminRouteGuard>
      );
    } else {
      switch (route) {
      case 'admin/school':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_SCHOOL">
            <AdminSchoolPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/community':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_COMMUNITY">
            <AdminCommunityPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/users':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_USERS">
            <AdminUsersPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/roles':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_ROLES">
            <AdminRolesPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/audit':
        adminContent = (
          <AdminRouteGuard requiredPermission="VIEW_AUDIT_LOGS">
            <AdminAuditPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/cms':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_CMS">
            <AdminCmsPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/products':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_PRODUCTS">
            <AdminProductsPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/codes':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_CODES">
            <AdminCodesPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/orders':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_ORDERS">
            <AdminOrdersPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/courses':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_COURSES">
            <AdminPlaceholderPage
              title="Curriculum Courses & Lessons"
              subtitle="Assemble structured modules, lesson markdown, and laboratory exercises for ZIRON School."
              code="CURRICULA_01"
              status="SCAFFOLDED"
              milestoneDescription="Curriculum category CMS is fully functional in Firestore. Course lesson sequence editor planned for next milestone."
            />
          </AdminRouteGuard>
        );
        break;
      case 'admin/certificates':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_SCHOOL">
            <AdminCertificatesPage />
          </AdminRouteGuard>
        );
        break;
      case 'admin/rewards':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_ALL">
            <AdminPlaceholderPage
              title="Rewards & XP Gamification Engine"
              subtitle="Configure milestone reward thresholds, daily check-in XP, and streak badges."
              code="GAMIFY_01"
              status="PLANNED"
              milestoneDescription="Gamification XP and Leveling schemas defined. Milestone trigger control panel planned for gamification milestone."
            />
          </AdminRouteGuard>
        );
        break;
      case 'admin/notifications':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_COMMUNITY">
            <AdminPlaceholderPage
              title="Broadcast Notifications"
              subtitle="Dispatch platform-wide notices, protocol reminders, and email advisories."
              code="NOTIF_01"
              status="PLANNED"
              milestoneDescription="Community announcement service active. Direct push and multi-channel notification dispatcher planned for messaging milestone."
            />
          </AdminRouteGuard>
        );
        break;
      case 'admin/analytics':
        adminContent = (
          <AdminRouteGuard requiredPermission="VIEW_ANALYTICS">
            <AdminPlaceholderPage
              title="Operational Analytics & Telemetry"
              subtitle="Real-time participant engagement, completion ratios, and inventory velocity."
              code="ANALYTICS_01"
              status="PLANNED"
              milestoneDescription="Data logging models configured. Real aggregated cohort telemetry will stream dynamically as subject participation expands."
            />
          </AdminRouteGuard>
        );
        break;
      case 'admin/settings':
        adminContent = (
          <AdminRouteGuard requiredPermission="MANAGE_SETTINGS">
            <AdminPlaceholderPage
              title="Platform Settings & Compliance"
              subtitle="Configure market currency (DZD), localization defaults, and security policies."
              code="SETTINGS_01"
              status="PLANNED"
              milestoneDescription="Platform configuration schemas established. Live system preference control panel planned for compliance milestone."
            />
          </AdminRouteGuard>
        );
        break;
      case 'admin':
      default:
        adminContent = (
          <AdminRouteGuard>
            <AdminDashboardPage />
          </AdminRouteGuard>
        );
        break;
      }
    }

    return (
      <AdminShell>
        <SeoHead noindex title="Admin Console | ZIRON" />
        {adminContent}
      </AdminShell>
    );
  }

  // Customer application routes routed through CustomerAppShell
  if (route.startsWith('app')) {
    let appContent: React.ReactNode;
    if (route.startsWith('app/orders/')) {
      const orderId = route.substring('app/orders/'.length);
      appContent = (
        <CustomerRouteGuard>
          <CustomerOrdersPage orderId={orderId} />
        </CustomerRouteGuard>
      );
    } else {
      switch (route) {
      case 'app/journey':
        appContent = (
          <CustomerRouteGuard>
            <JourneyPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/products':
        appContent = (
          <CustomerRouteGuard>
            <ProductsPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/products/activate':
        appContent = (
          <CustomerRouteGuard>
            <ActivateProductPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/orders':
        appContent = (
          <CustomerRouteGuard>
            <CustomerOrdersPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/community':
        appContent = (
          <CustomerRouteGuard>
            <AppCommunityPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/school':
        appContent = (
          <CustomerRouteGuard>
            <AppSchoolPage initialView="dashboard" />
          </CustomerRouteGuard>
        );
        break;
      case 'app/school/courses':
        appContent = (
          <CustomerRouteGuard>
            <AppSchoolPage initialView="catalog" />
          </CustomerRouteGuard>
        );
        break;
      case 'app/school/certificates':
        appContent = (
          <CustomerRouteGuard>
            <CertificatesPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/restart':
        appContent = (
          <CustomerRouteGuard>
            <AppRestartPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/rewards':
        appContent = (
          <CustomerRouteGuard>
            <RewardsPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/certificates':
        appContent = (
          <CustomerRouteGuard>
            <CertificatesPage />
          </CustomerRouteGuard>
        );
        break;
      case 'app/profile':
        appContent = (
          <CustomerRouteGuard>
            <ProfilePage />
          </CustomerRouteGuard>
        );
        break;
      case 'app':
      default:
        if (route.startsWith('app/school/courses/')) {
          const coursePath = route.replace('app/school/courses/', '');
          if (coursePath.endsWith('/learn')) {
            const courseId = coursePath.replace('/learn', '');
            appContent = (
              <CustomerRouteGuard>
                <AppSchoolPage initialView="player" initialCourseId={courseId} />
              </CustomerRouteGuard>
            );
          } else {
            appContent = (
              <CustomerRouteGuard>
                <AppSchoolPage initialView="detail" initialCourseId={coursePath} />
              </CustomerRouteGuard>
            );
          }
        } else {
          appContent = (
            <CustomerRouteGuard>
              <DashboardPage />
            </CustomerRouteGuard>
          );
        }
        break;
      }
    }

    return (
      <CustomerAppShell>
        <SeoHead noindex title="Customer Portal | ZIRON" />
        {appContent}
      </CustomerAppShell>
    );
  }

  // Public routes routed through PublicShell
  let publicContent: React.ReactNode;
  let seoNode: React.ReactNode = null;

  switch (route) {
    case 'profile':
      seoNode = <SeoHead noindex title="Customer Profile | ZIRON" />;
      publicContent = (
        <CustomerRouteGuard>
          <ProfilePage />
        </CustomerRouteGuard>
      );
      break;
    case 'login':
      seoNode = <SeoHead noindex title="Sign In | ZIRON" />;
      publicContent = <LoginPage />;
      break;
    case 'register':
      seoNode = <SeoHead noindex title="Create Account | ZIRON" />;
      publicContent = <RegisterPage />;
      break;
    case 'community':
    case 'school':
    case 'ziron':
    case 'program':
    case 'science':
    case 'quality':
    case 'verify':
    case 'verify/certificate':
    case 'verify-certificate':
    case 'shop':
    case 'about':
    case 'restart':
    case 'faq':
    case '': {
      const normalizedRoute = route === 'verify-certificate' ? 'verify/certificate' : route;
      const seoConfig = PUBLIC_SEO_CONFIGS[normalizedRoute] || PUBLIC_SEO_CONFIGS[''];
      const pageTitle = seoConfig.title[locale] || seoConfig.title.en;
      const pageDesc = seoConfig.description[locale] || seoConfig.description.en;

      let structuredData: any = null;
      if (normalizedRoute === '') {
        structuredData = [generateOrganizationSchema(), generateWebSiteSchema()];
      } else if (normalizedRoute === 'shop' || normalizedRoute === 'ziron') {
        structuredData = [
          ...generateProductsSchema(),
          generateBreadcrumbSchema(normalizedRoute, pageTitle, locale),
        ];
      } else if (normalizedRoute === 'faq') {
        const faq = generateFaqSchema(locale);
        const breadcrumb = generateBreadcrumbSchema('faq', pageTitle, locale);
        structuredData = faq ? [faq, breadcrumb] : [breadcrumb];
      } else {
        structuredData = generateBreadcrumbSchema(normalizedRoute, pageTitle, locale);
      }

      seoNode = (
        <SeoHead
          title={pageTitle}
          description={pageDesc}
          ogType={seoConfig.ogType || 'website'}
          route={normalizedRoute}
          locale={locale}
          structuredData={structuredData}
        />
      );

      switch (normalizedRoute) {
        case 'community':
          publicContent = <CommunityPage />;
          break;
        case 'school':
          publicContent = <SchoolPage />;
          break;
        case 'ziron':
          publicContent = <ZironProductPage />;
          break;
        case 'program':
          publicContent = <ProgramPage />;
          break;
        case 'science':
          publicContent = <SciencePage />;
          break;
        case 'quality':
          publicContent = <QualityPage />;
          break;
        case 'verify':
          publicContent = <VerifyPage />;
          break;
        case 'verify/certificate':
          publicContent = <CertificateVerificationPage />;
          break;
        case 'shop':
          publicContent = <ShopPage />;
          break;
        case 'about':
          publicContent = <AboutPage />;
          break;
        case 'restart':
          publicContent = <RestartPage />;
          break;
        case 'faq':
          publicContent = <FaqPage />;
          break;
        case '':
        default:
          publicContent = <HomePage />;
          break;
      }
      break;
    }
    default:
      seoNode = <SeoHead noindex title="404 — Page Not Found | ZIRON" />;
      publicContent = <NotFoundPage />;
      break;
  }

  return (
    <PublicShell>
      {seoNode}
      {publicContent}
    </PublicShell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <I18nProvider>
        <RouterOutlet />
      </I18nProvider>
    </AuthProvider>
  );
}
