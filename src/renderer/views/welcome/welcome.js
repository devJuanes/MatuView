import { api, state } from '../../js/store.js';
import { setLoading } from '../auth/form.js';
import { toast } from '../../js/ui/components.js';

export const template = 'welcome/welcome.html';

export function mount(root, { go }) {
  const start = root.querySelector('[data-action="start"]');
  start.addEventListener('click', async () => {
    setLoading(start, true);
    try {
      state.settings = await api.setup.begin();
      await go('setup');
    } catch (err) {
      setLoading(start, false);
      toast(err.message, 'error');
    }
  });
  const heading = root.querySelector('h1');
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}
