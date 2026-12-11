import type { FeedSubscription } from './api';
import type { PlanetarySystem } from './galaxy';

export function setupGalaxyEditor(
  getSystems: () => PlanetarySystem[],
  getFeeds: () => Promise<FeedSubscription[]>,
  save: (systems: PlanetarySystem[]) => Promise<void>,
  add: HTMLButtonElement,
) {
  const dialog = document.querySelector<HTMLDialogElement>('#galaxy-editor')!;
  const form = document.querySelector<HTMLFormElement>('#galaxy-edit-form')!;
  const status = document.querySelector<HTMLElement>('#galaxy-editor-status')!;
  const select = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const current = () => getSystems().find(({ id }) => id === select('system').value);
  const editable = () => getSystems().filter(({ id }) => id !== 'classic' && id !== 'unclassified');

  function fill() {
    const system = current();
    const angle = editable().length * 2.399963;
    const radius = 9 * Math.sqrt(editable().length + 1);
    input('name').value = system?.name ?? '';
    input('color').value = system?.color ?? '#a0b4ff';
    input('x').value = String(system?.x ?? Math.round(Math.cos(angle) * radius));
    input('y').value = String(system?.y ?? Math.round(Math.sin(angle) * radius));
    input('orbitCount').value = String(system?.orbitCount ?? 5);
    input('constellation').value = system?.constellation ?? '';
    for (const option of select('feeds').options) option.selected = system?.feedIds.includes(Number(option.value)) ?? false;
    select('merge').replaceChildren(new Option('惑星系を選択', ''), ...editable()
      .filter(({ id }) => id !== system?.id).map(({ name, id }) => new Option(name, id)));
    for (const button of form.querySelectorAll<HTMLButtonElement>('[data-action]')) {
      button.disabled = button.dataset.action !== 'close' && !system;
    }
  }

  function updateChoices(id = '') {
    select('system').replaceChildren(new Option('新規作成', ''), ...editable().map(({ name, id }) => new Option(name, id)));
    select('system').value = id;
    fill();
  }

  add.addEventListener('click', async () => {
    updateChoices();
    dialog.showModal();
    status.textContent = '購読先を取得中…';
    try {
      select('feeds').replaceChildren(...(await getFeeds()).map(({ title, id }) => new Option(title, String(id))));
      status.textContent = '';
      fill();
    } catch {
      status.textContent = '購読先を取得できません。';
    }
  });
  select('system').addEventListener('change', fill);
  async function submit(action: string) {
    const source = current();
    const systems = getSystems().map((system) => ({ ...system }));
    const id = source?.id ?? crypto.randomUUID();
    const feedIds = Array.from(select('feeds').selectedOptions, (option) => Number(option.value));
    let selectedId = id;
    let next = systems;
    if (action === 'save') {
      if (!form.reportValidity()) return;
      const system: PlanetarySystem = {
        id, name: input('name').value.trim(), color: input('color').value,
        x: input('x').valueAsNumber, y: input('y').valueAsNumber,
        orbitCount: input('orbitCount').valueAsNumber, constellation: input('constellation').value.trim(),
        feedIds,
      };
      if (!system.name) { status.textContent = '名前を入力してください。'; return; }
      next = source ? systems.map((item) => item.id === id ? system : item) : [...systems, system];
    } else if (source) {
      if (action === 'copy' || action === 'split') {
        if (action === 'split' && (!feedIds.length || feedIds.some((feed) => !source.feedIds.includes(feed)))) {
          status.textContent = '分割するには、現在所属する購読先を選択してください。';
          return;
        }
        selectedId = crypto.randomUUID();
        next.push({ ...source, id: selectedId, name: source.name.slice(0, 75) + (action === 'copy' ? ' 複製' : ' 分割'),
          x: source.x > 995 ? source.x - 5 : source.x + 5, feedIds: action === 'copy' ? source.feedIds : feedIds });
        if (action === 'split') next.find((system) => system.id === source.id)!.feedIds = source.feedIds.filter((feed) => !feedIds.includes(feed));
      } else if (action === 'delete') {
        next = systems.filter((system) => system.id !== id);
        selectedId = '';
      } else if (action === 'merge') {
        const destination = systems.find((system) => system.id === select('merge').value);
        if (!destination) { status.textContent = '統合先を選択してください。'; return; }
        destination.feedIds = [...new Set([...destination.feedIds, ...source.feedIds])];
        next = systems.filter((system) => system.id !== id);
        selectedId = destination.id;
      }
    }
    const fields = Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input,select,button'));
    fields.forEach((field) => { field.disabled = true; });
    try {
      await save(next);
      status.textContent = '銀河の配置を保存しました。';
    } catch (error) {
      status.textContent = (error as Error).message;
      selectedId = source?.id ?? '';
    } finally {
      fields.forEach((field) => { field.disabled = false; });
      updateChoices(selectedId);
    }
  }
  form.addEventListener('submit', (event) => { event.preventDefault(); void submit('save'); });
  form.addEventListener('click', (event) => {
    const action = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-action]')?.dataset.action;
    if (action === 'close') dialog.close();
    else if (action) void submit(action);
  });
}
