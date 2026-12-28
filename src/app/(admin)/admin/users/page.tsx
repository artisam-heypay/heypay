import type { Metadata } from "next";
import Link from "next/link";
import { getSessionUser } from "@/server/auth/sessions";
import { listUsers } from "@/server/admin/users";
import { formatDay } from "@/lib/dates";
import { StatBadge } from "@/components/admin/StatBadge";
import { UserActiveToggle } from "@/components/admin/UserActiveToggle";
import { UserRoleControl } from "@/components/admin/UserRoleControl";

export const metadata: Metadata = { title: "Admin users" };
export const dynamic = "force-dynamic";

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; cursor?: string }>;
}) {
  const [sp, me] = await Promise.all([searchParams, getSessionUser()]);
  const page = await listUsers({ q: sp.q, cursor: sp.cursor, limit: 20 });

  return (
    <section aria-labelledby="admin-users-heading">
      <h1
        id="admin-users-heading"
        className="font-display text-headline-lg-mobile text-on-surface lg:text-headline-lg"
      >
        Users
      </h1>

      <form className="mt-stack-lg flex flex-wrap gap-stack-sm" role="search" action="/admin/users">
        <input
          type="search"
          name="q"
          defaultValue={sp.q ?? ""}
          placeholder="Search username"
          aria-label="Search users"
          className="min-h-11 min-w-52 flex-1 rounded-lg border border-outline bg-surface-container-lowest px-stack-md py-2 text-body-md placeholder:text-on-surface-variant"
        />
        <button
          type="submit"
          className="inline-flex min-h-11 items-center rounded-lg bg-primary px-stack-lg py-2 font-display font-bold text-on-primary"
        >
          Search
        </button>
        {sp.q && (
          <Link
            href="/admin/users"
            className="inline-flex min-h-11 items-center rounded-lg px-stack-md text-body-sm font-medium text-primary-ink hover:bg-primary/5"
          >
            Clear
          </Link>
        )}
      </form>

      <div className="mt-stack-lg tonal-card overflow-hidden rounded-lg">
        <div
          aria-hidden
          className="hidden bg-surface-container-low px-stack-md py-3 text-left text-label-md uppercase text-on-surface-variant md:grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_minmax(0,0.9fr)_minmax(0,1.4fr)] md:items-center md:gap-stack-md"
        >
          <span>Username</span>
          <span>Role</span>
          <span>Status</span>
          <span>Created</span>
          <span>Actions</span>
        </div>

        {page.items.length === 0 ? (
          <p className="px-stack-md py-stack-lg text-center text-body-md text-on-surface-variant">
            No users found.
          </p>
        ) : (
          <ul className="divide-y divide-outline-variant">
            {page.items.map((u) => {
              const isSelf = me?.id === u.id;
              return (
                <li
                  key={u.id}
                  className="flex flex-col gap-stack-sm px-stack-md py-stack-md md:grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_minmax(0,0.9fr)_minmax(0,1.4fr)] md:items-center md:gap-stack-md"
                >
                  <div className="flex flex-wrap items-center justify-between gap-stack-sm md:block">
                    <p className="font-display text-body-md font-medium text-on-surface">
                      {u.username}
                      {isSelf && (
                        <span className="ml-2 text-body-sm font-normal text-on-surface-variant">
                          (you)
                        </span>
                      )}
                    </p>
                    <span className="text-label-md uppercase text-on-surface-variant md:hidden">
                      {u.role}
                    </span>
                  </div>
                  <p className="hidden text-label-md uppercase text-on-surface-variant md:block">
                    {u.role}
                  </p>
                  <div className="flex flex-wrap items-center gap-stack-sm">
                    {u.isActive ? (
                      <StatBadge tone="settled">Active</StatBadge>
                    ) : (
                      <StatBadge tone="error">Inactive</StatBadge>
                    )}
                    <span className="font-mono text-mono-data text-on-surface-variant md:hidden">
                      {formatDay(u.createdAt)}
                    </span>
                  </div>
                  <p className="hidden whitespace-nowrap font-mono text-mono-data text-on-surface-variant md:block">
                    {formatDay(u.createdAt)}
                  </p>
                  <div className="flex flex-wrap items-center gap-stack-sm">
                    {!isSelf && (
                      <UserActiveToggle id={u.id} isActive={u.isActive} username={u.username} />
                    )}
                    {u.canChangeRole && u.role !== "ADMIN" ? (
                      <UserRoleControl id={u.id} role={u.role} username={u.username} />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {page.nextCursor ? (
        <div className="mt-stack-lg flex justify-end">
          <Link
            href={`/admin/users?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), cursor: page.nextCursor }).toString()}`}
            className="inline-flex min-h-11 items-center rounded-lg border border-outline px-stack-lg py-2 font-display text-body-md font-semibold text-primary-ink hover:bg-surface-container-high"
          >
            Next page
          </Link>
        </div>
      ) : null}
    </section>
  );
}
