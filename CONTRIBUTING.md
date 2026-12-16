# Working on the extension

```bash
npm install
npm test
npm run typecheck
npm run package
```

`examples/orders-api` is a small Nest service to open in the editor. It reports to Observe when `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` are set.

To use a local API, set `nestjsObserve.apiUrl` in your user settings. The extension needs the API's `/editor/*` endpoints.
