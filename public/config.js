/* Runtime configuration.
 * After deploying worker/, set apiBase to the Worker origin, e.g.
 *   window.TARIFF_CONFIG = { apiBase: 'https://tariff-subscribe.example.workers.dev' };
 * Leave empty to build the site without a live subscription API.
 */
window.TARIFF_CONFIG = {
  apiBase: 'https://isp-cn-api.acei.loc.cc',
  siteName: '资费观察',
};
