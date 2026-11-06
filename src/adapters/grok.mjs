import responses from './responses.mjs';

// Grok Build sessions use the CLI proxy, not the public API-key endpoint.
export default {
  ...responses,
  type: 'grok-responses',
  headers(provider, account) {
    const headers = responses.headers(provider, account);
    headers['X-XAI-Token-Auth'] = 'xai-grok-cli';
    if (account.secret.subject) headers['x-userid'] = account.secret.subject;
    return headers;
  },
};
