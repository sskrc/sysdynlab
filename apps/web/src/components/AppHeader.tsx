import { Link } from 'react-router';
import type { User } from '@/lib/api';
import { LanguageMenu, ThemeToggle, UserMenu } from './AppMenus';
import { Logo } from './Logo';

export function AppHeader({ user }: { user: User | null }) {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface/85 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link to="/" className="rounded-md outline-none">
          <Logo />
        </Link>
        <div className="flex items-center gap-1">
          <LanguageMenu user={user} />
          <ThemeToggle />
          {user && (
            <div className="ml-2">
              <UserMenu user={user} />
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
