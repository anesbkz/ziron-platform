import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  User,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendEmailVerification,
  onAuthStateChanged,
  updateProfile,
} from 'firebase/auth';
import { auth } from '@/config/firebase';
import { supabase } from '@/config/supabase';
import { UserProfile, CustomerRegistrationPayload, CustomerProfileUpdatePayload } from '@/types/models';
import { AppRole, AppPermission } from '@/types/rbac';
import {
  aggregatePermissions,
  hasRole as checkRole,
  hasAnyRole as checkAnyRole,
  hasPermission as checkPermission,
  isStaff as checkStaff,
  isAdmin as checkAdmin,
  isSuperAdmin as checkSuperAdmin,
} from '@/lib/rbac/permissions';
import {
  getUserProfile,
  createInitialUserProfile,
  updateSafeProfileFields,
} from '@/services/userService';
import { AuthBridgeService, AuthBridgeStatus } from '@/services/auth';
import { SupabaseUserService, SupabaseSignUpPayload } from '@/services/user/supabaseUserService';
import { isSupabaseActive } from '@/services/adapter/adapterConfig';

interface AuthContextType {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  roles: AppRole[];
  permissions: Set<AppPermission>;
  isStaff: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  hasRole: (role: AppRole) => boolean;
  hasAnyRole: (roles: AppRole[]) => boolean;
  hasPermission: (permission: AppPermission) => boolean;
  login: (email: string, pass: string) => Promise<void>;
  register: (payloadOrEmail: CustomerRegistrationPayload | string, pass?: string, name?: string) => Promise<void>;
  updateProfileData: (data: CustomerProfileUpdatePayload) => Promise<void>;
  logout: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  sendEmailVerificationLink: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  bridgeStatus: AuthBridgeStatus;
}

const AuthContext = createContext<AuthContextType | null>(null);

/**
 * Maps Supabase Auth user record to the canonical application User representation,
 * ensuring 100% type and interface backwards-compatibility for existing UI components.
 */
function mapSupabaseUserToAuthUser(sbUser: any): User {
  const meta = sbUser?.user_metadata || {};
  const displayName =
    meta.full_name ||
    (meta.first_name ? `${meta.first_name} ${meta.last_name || ''}`.trim() : null) ||
    sbUser?.email?.split('@')[0] ||
    'Subject';

  return {
    uid: sbUser.id,
    email: sbUser.email || null,
    displayName,
    emailVerified: Boolean(sbUser.email_confirmed_at),
    phoneNumber: sbUser.phone || null,
    photoURL: meta.avatar_url || null,
    isAnonymous: false,
    metadata: {
      creationTime: sbUser.created_at || new Date().toISOString(),
      lastSignInTime: sbUser.last_sign_in_at || sbUser.created_at || new Date().toISOString(),
    },
    providerData: [],
    refreshToken: '',
    tenantId: null,
    delete: async () => {},
    getIdToken: async () => '',
    getIdTokenResult: async () => ({} as any),
    reload: async () => {},
    toJSON: () => ({}),
    providerId: 'supabase',
  } as unknown as User;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  // Firestore profile loader for controlled rollback path
  const loadUserProfile = async (firebaseUser: User | null): Promise<UserProfile | null> => {
    if (!firebaseUser) {
      setProfile(null);
      return null;
    }

    try {
      let p = await getUserProfile(firebaseUser.uid);
      if (!p) {
        p = await createInitialUserProfile(
          firebaseUser.uid,
          firebaseUser.email || '',
          firebaseUser.displayName || ''
        );
      }
      p.emailVerified = firebaseUser.emailVerified;
      setProfile(p);
      return p;
    } catch (error) {
      console.error('Failed to load user profile from Firestore:', error);
      const fallback: UserProfile = {
        uid: firebaseUser.uid,
        email: firebaseUser.email || '',
        displayName: firebaseUser.displayName || 'Subject',
        status: 'active',
        roles: ['CUSTOMER'],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        onboardingCompleted: false,
        communityAccess: false,
        schoolAccess: false,
        xp: 0,
        level: 1,
        locale: 'en',
        emailVerified: firebaseUser.emailVerified,
        phoneVerified: false,
        profileCompleteness: 15,
      };
      setProfile(fallback);
      return fallback;
    }
  };

  // Authoritative Supabase public.users profile loader
  const loadSupabaseProfile = async (
    sbUser: { id: string; email?: string | null; user_metadata?: any; email_confirmed_at?: string | null; phone_confirmed_at?: string | null }
  ): Promise<UserProfile | null> => {
    if (!sbUser || !sbUser.id) {
      setProfile(null);
      return null;
    }

    try {
      const p = await SupabaseUserService.getProfile(sbUser.id);
      if (p) {
        setProfile(p);
        return p;
      }

      // Safe transient fallback to prevent UI crash before initial public.users read
      const meta = sbUser.user_metadata || {};
      const fallback: UserProfile = {
        uid: sbUser.id,
        email: sbUser.email || '',
        displayName:
          meta.full_name ||
          (meta.first_name ? `${meta.first_name} ${meta.last_name || ''}`.trim() : null) ||
          sbUser.email?.split('@')[0] ||
          'Subject',
        status: 'active',
        roles: ['CUSTOMER'],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        onboardingCompleted: true,
        communityAccess: false,
        schoolAccess: false,
        xp: 0,
        level: 1,
        locale: meta.preferred_language || 'en',
        emailVerified: Boolean(sbUser.email_confirmed_at),
        phoneVerified: Boolean(sbUser.phone_confirmed_at),
        profileCompleteness: 15,
      };
      setProfile(fallback);
      return fallback;
    } catch (error) {
      console.error('Failed to load user profile from Supabase public.users:', error);
      return null;
    }
  };

  useEffect(() => {
    if (isSupabaseActive()) {
      let isMounted = true;

      // 1. Authoritative initial Supabase session check
      supabase.auth.getSession().then(async ({ data: { session } }) => {
        if (!isMounted) return;
        if (session?.user) {
          setUser(mapSupabaseUserToAuthUser(session.user));
          await loadSupabaseProfile(session.user);
        } else {
          setUser(null);
          setProfile(null);
        }
        if (isMounted) setLoading(false);
      }).catch((err) => {
        console.warn('Supabase getSession error:', err);
        if (isMounted) setLoading(false);
      });

      // 2. Authoritative Supabase Auth State Change Listener
      const { data: { subscription } } = supabase.auth.onAuthStateChange(
        async (_event, session) => {
          if (!isMounted) return;
          if (session?.user) {
            setUser(mapSupabaseUserToAuthUser(session.user));
            await loadSupabaseProfile(session.user);
          } else {
            setUser(null);
            setProfile(null);
          }
          if (isMounted) setLoading(false);
        }
      );

      return () => {
        isMounted = false;
        subscription.unsubscribe();
      };
    }

    // Controlled Rollback Path / Default Unconfigured: Firebase Auth lifecycle
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        const p = await loadUserProfile(currentUser);
        // Non-blocking JIT bridge sync to parallel Supabase Auth foundation
        AuthBridgeService.syncFirebaseUserToSupabase(currentUser, p).catch((err) => {
          console.warn('[AuthBridge] Non-blocking JIT background sync notice:', err);
        });
      } else {
        setProfile(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const login = async (email: string, pass: string) => {
    setLoading(true);
    try {
      if (isSupabaseActive()) {
        const result = await SupabaseUserService.signIn(email, pass);
        if (!result.success || !result.userId) {
          throw new Error(result.error || 'Failed to sign in with Supabase Auth');
        }
        const { data: authData } = await supabase.auth.getUser();
        if (authData?.user) {
          setUser(mapSupabaseUserToAuthUser(authData.user));
          await loadSupabaseProfile(authData.user);
        } else {
          await loadSupabaseProfile({ id: result.userId, email });
        }
        return;
      }

      // Controlled rollback path: Firebase production behavior
      const cred = await signInWithEmailAndPassword(auth, email, pass);
      await loadUserProfile(cred.user);
    } finally {
      setLoading(false);
    }
  };

  const register = async (
    payloadOrEmail: CustomerRegistrationPayload | string,
    pass?: string,
    name?: string
  ) => {
    setLoading(true);
    try {
      if (isSupabaseActive()) {
        let signUpPayload: SupabaseSignUpPayload;
        if (typeof payloadOrEmail === 'object') {
          const p = payloadOrEmail;
          signUpPayload = {
            email: p.email,
            password: p.password,
            firstName: p.firstName,
            lastName: p.lastName,
            dateOfBirth: p.dateOfBirth,
            phone: p.phone,
            country: p.country,
            wilaya: p.wilaya,
            city: p.city,
            address: p.address,
            preferredLanguage: p.preferredLanguage,
          };
        } else {
          const email = payloadOrEmail;
          const password = pass || '';
          const parts = (name || '').trim().split(' ');
          const firstName = parts[0] || email.split('@')[0];
          const lastName = parts.slice(1).join(' ') || '';
          signUpPayload = {
            email,
            password,
            firstName,
            lastName,
          };
        }

        const result = await SupabaseUserService.signUp(signUpPayload);
        if (!result.success || !result.userId) {
          throw new Error(result.error || 'Failed to register with Supabase Auth');
        }

        // The on_auth_user_created database trigger auto-creates public.users
        const { data: authData } = await supabase.auth.getUser();
        if (authData?.user) {
          setUser(mapSupabaseUserToAuthUser(authData.user));
          await loadSupabaseProfile(authData.user);
        } else {
          await loadSupabaseProfile({
            id: result.userId,
            email: signUpPayload.email,
            user_metadata: {
              first_name: signUpPayload.firstName,
              last_name: signUpPayload.lastName,
              full_name: `${signUpPayload.firstName} ${signUpPayload.lastName}`.trim(),
            },
          });
        }
        return;
      }

      // Controlled rollback path: Firebase production behavior
      if (typeof payloadOrEmail === 'object') {
        const p = payloadOrEmail;
        const cred = await createUserWithEmailAndPassword(auth, p.email, p.password);
        const displayName = `${p.firstName} ${p.lastName}`.trim();
        if (displayName) {
          await updateProfile(cred.user, { displayName });
        }
        await createInitialUserProfile(
          cred.user.uid,
          p.email,
          displayName,
          ['CUSTOMER'],
          p
        );
        await loadUserProfile(cred.user);
      } else {
        const email = payloadOrEmail;
        const password = pass || '';
        const cred = await createUserWithEmailAndPassword(auth, email, password);
        if (name) {
          await updateProfile(cred.user, { displayName: name });
        }
        await createInitialUserProfile(cred.user.uid, email, name || '');
        await loadUserProfile(cred.user);
      }
    } finally {
      setLoading(false);
    }
  };

  const updateProfileData = async (data: CustomerProfileUpdatePayload) => {
    if (!user) throw new Error('User must be authenticated to update profile.');
    setLoading(true);
    try {
      if (isSupabaseActive()) {
        const result = await SupabaseUserService.updateSafeProfile(user.uid, data);
        if (!result.success) {
          throw new Error(result.error || 'Failed to update profile in Supabase');
        }
        await refreshProfile();
        return;
      }

      // Controlled rollback path: Firebase
      await updateSafeProfileFields(user.uid, data, profile || undefined);
      const newDisplayName = data.displayName || (data.firstName && data.lastName ? `${data.firstName} ${data.lastName}`.trim() : undefined);
      if (newDisplayName && auth.currentUser) {
        await updateProfile(auth.currentUser, { displayName: newDisplayName });
      }
      await loadUserProfile(user);
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    setLoading(true);
    try {
      if (isSupabaseActive()) {
        await SupabaseUserService.signOut();
      } else {
        await signOut(auth);
        await AuthBridgeService.signOutSupabase();
      }
      setUser(null);
      setProfile(null);
    } finally {
      setLoading(false);
    }
  };

  const resetPassword = async (email: string) => {
    if (isSupabaseActive()) {
      const result = await SupabaseUserService.resetPassword(email);
      if (!result.success) {
        throw new Error(result.error || 'Password reset request failed');
      }
      return;
    }
    await AuthBridgeService.requestPasswordReset(email, { preferProvider: 'firebase' });
  };

  const sendEmailVerificationLink = async () => {
    if (isSupabaseActive()) {
      if (user?.email) {
        const { error } = await supabase.auth.resend({
          type: 'signup',
          email: user.email,
        });
        if (error) {
          throw new Error(error.message);
        }
      }
      return;
    }
    if (auth.currentUser) {
      await sendEmailVerification(auth.currentUser);
    }
  };

  const refreshProfile = async () => {
    if (!user) return;
    if (isSupabaseActive()) {
      const { data: authData } = await supabase.auth.getUser();
      await loadSupabaseProfile(authData?.user || { id: user.uid, email: user.email });
    } else {
      await loadUserProfile(user);
    }
  };

  const roles = profile?.roles || [];
  const permissions = aggregatePermissions(roles);

  const value: AuthContextType = {
    user,
    profile,
    loading,
    roles,
    permissions,
    isStaff: checkStaff(profile),
    isAdmin: checkAdmin(profile),
    isSuperAdmin: checkSuperAdmin(profile),
    hasRole: (r: AppRole) => checkRole(profile, r),
    hasAnyRole: (rs: AppRole[]) => checkAnyRole(profile, rs),
    hasPermission: (p: AppPermission) => checkPermission(profile, p),
    login,
    register,
    updateProfileData,
    logout,
    resetPassword,
    sendEmailVerificationLink,
    refreshProfile,
    bridgeStatus: AuthBridgeService.getStatus(),
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
