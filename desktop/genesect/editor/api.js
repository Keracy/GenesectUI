// @ts-check
/** @typedef {{project_id:string,tab_id:string,tab_name:string}} Scope */
/** @typedef {{id:string,kind:'generation'|'manual'|'upscale'|'lab'|'video',tab:string,name:string,total:number,project_id:string}} Job */
/** @typedef {{queue:{hold:boolean,waiting:Job[],current:Job|null},meta:Record<string,unknown>,generation:Record<string,unknown>}} Task */
/** @typedef {{series:string,file:string,created:number,favorite:boolean,number:number}} Picture */
/** @typedef {{total:number,offset:number,cursor:string,items:Picture[]}} Page */
/** @typedef {{mode:string,trash:boolean,limit:number,offset:number,cursor?:string}} PageRequest */

/** @param {string} token */
export function createApi(token) {
  /**
   * @param {string} action
   * @param {object} payload
   * @param {Scope} scope
   * @returns {Promise<any>}
   */
  async function send(action, payload, scope) {
    const response = await fetch('/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Session': token },
      body: JSON.stringify({ ...payload, ...scope }),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(Error(data.message), { rejected: true });
    return data;
  }

  /** @param {Scope} scope @returns {Promise<Task>} */
  async function task(scope) {
    const data = await send('task', {}, scope);
    if (!Array.isArray(data?.queue?.waiting) || !data.meta || !data.generation)
      throw Error('Некорректный ответ очереди.');
    return data;
  }

  /** @param {PageRequest} request @param {Scope} scope @returns {Promise<Page | {groups:object[]}>} */
  async function gallery(request, scope) {
    const data = await send('gallery', request, scope);
    // A window that was open during an update can still be served by the older host.
    if (Array.isArray(data?.groups)) return { groups: data.groups };
    if (
      !Number.isSafeInteger(data?.total) ||
      data.total < 0 ||
      !Array.isArray(data.items) ||
      data.items.length > request.limit ||
      typeof data.cursor !== 'string' ||
      !Number.isSafeInteger(data.offset) ||
      data.offset < 0 ||
      data.items.some(
        (/** @type {Picture} */ row, /** @type {number} */ i) =>
          !row ||
          row.number !== data.offset + i + 1 ||
          row.number > data.total ||
          typeof row.series !== 'string' ||
          typeof row.file !== 'string'
      )
    )
      throw Error('Некорректная страница галереи.');
    return data;
  }
  return { send, task, gallery };
}
