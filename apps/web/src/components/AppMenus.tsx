import { useQueryClient } from '@tanstack/react-query';
import { Languages, LogOut, Moon, Settings, Sun, Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api, type User } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { LANGUAGES } from '@/i18n';
import { Avatar } from './ui/misc';
import { Button } from './ui/button';
import {
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownMenu,
  DropdownSeparator,
  DropdownSub,
  DropdownSubContent,
  DropdownSubTrigger,
  DropdownTrigger,
} from './ui/dropdown';
import { Tooltip } from './ui/tooltip';

/** Switches the language, and remembers it in the account of a signed-in user. */
function useChangeLanguage(user?: User | null) {
  const { i18n } = useTranslation();
  const qc = useQueryClient();
  return async (code: string) => {
    await i18n.changeLanguage(code);
    if (user) {
      try {
        const u = await api.updateMe({ locale: code });
        qc.setQueryData(['me'], u);
      } catch {
        /* non-fatal */
      }
    }
  };
}

export function LanguageMenu({ user }: { user?: User | null }) {
  const { t, i18n } = useTranslation();
  const change = useChangeLanguage(user);
  return (
    <DropdownMenu>
      <Tooltip content={t('common.language')} side="bottom">
        <DropdownTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t('common.language')}>
            <Languages />
          </Button>
        </DropdownTrigger>
      </Tooltip>
      <DropdownContent align="end" className="min-w-[160px]">
        {LANGUAGES.map((l) => (
          <DropdownItem key={l.code} onSelect={() => void change(l.code)}>
            <span className="w-4">{i18n.resolvedLanguage === l.code && <Check />}</span>
            {l.label}
          </DropdownItem>
        ))}
      </DropdownContent>
    </DropdownMenu>
  );
}

/** The language and theme as items of another menu (where there is no room for their own buttons). */
export function AppearanceMenuItems({ user }: { user?: User | null }) {
  const { t, i18n } = useTranslation();
  const change = useChangeLanguage(user);
  const [theme, setTheme] = useTheme();
  return (
    <>
      <DropdownSub>
        <DropdownSubTrigger>
          <Languages />
          {t('common.language')}
        </DropdownSubTrigger>
        <DropdownSubContent className="min-w-[160px]">
          {LANGUAGES.map((l) => (
            <DropdownItem key={l.code} onSelect={() => void change(l.code)}>
              <span className="w-4">{i18n.resolvedLanguage === l.code && <Check />}</span>
              {l.label}
            </DropdownItem>
          ))}
        </DropdownSubContent>
      </DropdownSub>
      <DropdownItem onSelect={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
        {theme === 'dark' ? <Sun /> : <Moon />}
        {theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
      </DropdownItem>
    </>
  );
}

export function ThemeToggle() {
  const { t } = useTranslation();
  const [theme, setTheme] = useTheme();
  return (
    <Tooltip content={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')} side="bottom">
      <Button
        variant="ghost"
        size="icon"
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        aria-label={t('common.toggleTheme')}
      >
        {theme === 'dark' ? <Sun /> : <Moon />}
      </Button>
    </Tooltip>
  );
}

export function UserMenu({ user }: { user: User }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const logout = async () => {
    await api.logout().catch(() => undefined);
    qc.setQueryData(['me'], null);
    qc.removeQueries({ queryKey: ['projects'] });
    navigate('/login');
  };
  return (
    <DropdownMenu>
      <DropdownTrigger asChild>
        <button className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <Avatar name={user.name || user.email} color={user.color} src={user.avatarUrl} size={30} />
        </button>
      </DropdownTrigger>
      <DropdownContent align="end">
        <DropdownLabel>
          <div className="text-sm font-medium text-fg">{user.name}</div>
          <div className="text-xs font-normal text-fg-muted">{user.email}</div>
        </DropdownLabel>
        <DropdownSeparator />
        <DropdownItem onSelect={() => navigate('/settings')}>
          <Settings />
          {t('nav.accountSettings')}
        </DropdownItem>
        <DropdownItem onSelect={() => void logout()}>
          <LogOut />
          {t('nav.logout')}
        </DropdownItem>
      </DropdownContent>
    </DropdownMenu>
  );
}
