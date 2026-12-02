import { create } from 'zustand';
import { fetchSpace, saveSpaceItem } from '../api/space';
import { Organization, emptyOrganization, parseOrganization } from '../components/lab/labColors';

// La organización del chat (grupos, colores, favoritos) es del usuario: preferencia en su espacio. La copia local sólo evita el parpadeo al abrir.
const STORAGE = 'galecore:lab:groups:v1';
const PREFERENCE_KEY = 'chat-grupos';

function readOrganization(): Organization {
  try { return parseOrganization(JSON.parse(localStorage.getItem(STORAGE) || 'null')); } catch { return emptyOrganization(); }
}

// Lo guardado en el espacio manda; hasta que llega se muestra la copia local. Sólo se escribe lo que el usuario cambió.
let changed = false, hydrated = false, hydrating = false, syncReady = false, timer: ReturnType<typeof setTimeout> | undefined;
let pending: Array<(old: Organization) => Organization> = [];

interface State { organization: Organization; organize: (update: (old: Organization) => Organization) => void; hydrate: () => void }

export const useLabOrganization = create<State>((set, get) => {
  const persist = () => {
    const organization = get().organization;
    try { localStorage.setItem(STORAGE, JSON.stringify(organization)); } catch { /* sólo caché */ }
    clearTimeout(timer);
    if (!changed || !syncReady) return;
    timer = setTimeout(() => {
      saveSpaceItem('preference', PREFERENCE_KEY, { title: 'Grupos del chat', content: JSON.stringify(organization), format: 'json', visibility: 'private' })
        .catch(() => { /* conserva la organización local */ });
    }, 600);
  };
  return {
    organization: readOrganization(),
    organize: update => {
      changed = true;
      if (!hydrated) pending.push(update);
      set(s => ({ organization: update(s.organization) }));
      persist();
    },
    hydrate: () => {
      if (hydrated || hydrating) return;
      hydrating = true;
      fetchSpace('preference').then(({ items }) => {
        const item = items.find(i => i.kind === 'preference' && i.key === PREFERENCE_KEY && i.isOwn);
        if (item) {
          try {
            const canonical = parseOrganization(JSON.parse(item.content));
            set({ organization: pending.reduce((value, update) => update(value), canonical) });
          } catch { hydrating = false; return; }
        }
        pending = []; hydrated = true; hydrating = false; syncReady = true;
        persist();
      }).catch(() => { hydrating = false; /* conserva la organización local */ });
    },
  };
});

/** Para los tests: vuelve a leer lo local y a esperar al espacio. */
export function resetLabOrganization() {
  clearTimeout(timer);
  changed = false; hydrated = false; hydrating = false; syncReady = false; pending = [];
  useLabOrganization.setState({ organization: readOrganization() });
}
