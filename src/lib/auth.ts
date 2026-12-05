import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { compare } from "bcryptjs";
import { prisma } from "./prisma";

declare module "next-auth" {
  interface User {
    role?: string;
  }
  interface Session {
    user: {
      id: string;
      email: string;
      name: string;
      role: string;
    };
  }
}

declare module "@auth/core/jwt" {
  interface JWT {
    id: string;
    role: string;
  }
}

/**
 * Browser cookies are shared by every port on the same host, and every Auth.js app uses the same
 * default cookie names ("authjs.session-token", ...). So signing in to another platform on this
 * server (a different port) would overwrite this one's session and log you out. Giving this app
 * its own cookie names keeps the sessions apart. Only the names change: secure/httpOnly/sameSite
 * options keep the Auth.js defaults (they're merged in).
 * Set AUTH_COOKIE_PREFIX to give another deployment of this app on the same host its own sessions.
 * Changing the prefix signs everyone out once.
 */
const COOKIE_PREFIX = (process.env.AUTH_COOKIE_PREFIX || "sympl-pa").replace(/[^A-Za-z0-9_-]/g, "");
const cookieName = (name: string) => ({ name: `${COOKIE_PREFIX}.${name}` });

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  cookies: {
    sessionToken: cookieName("session-token"),
    callbackUrl: cookieName("callback-url"),
    csrfToken: cookieName("csrf-token"),
    pkceCodeVerifier: cookieName("pkce.code_verifier"),
    state: cookieName("state"),
    nonce: cookieName("nonce"),
    webauthnChallenge: cookieName("challenge"),
  },
  providers: [
    Credentials({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) return null;

        const user = await prisma.user.findUnique({
          where: { email: credentials.email as string },
        });

        if (!user) return null;

        const valid = await compare(
          credentials.password as string,
          user.passwordHash,
        );

        if (!valid) return null;

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
        };
      },
    }),
  ],
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  events: {
    async signIn({ user }) {
      if (user?.id) {
        await prisma.user.update({
          where: { id: user.id },
          data: { lastLoginAt: new Date() },
        });
      }
    },
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id!;
        token.role = user.role ?? "ANALYST";
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as string;
      }
      return session;
    },
  },
});
