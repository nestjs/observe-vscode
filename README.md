# NestJS Observe

Production numbers above the methods of your NestJS code, from [NestJS Observe](https://observe.nestjs.com).

![Requests, p95 and server errors above each route, with a hover on one of them](docs/hover.png)

- **Routes** show requests an hour, p95 and server errors.
- **Other methods** show calls an hour, the average and errors.
- **Hover** a method's name for p50, client errors, the p95 of the period before, recent errors and the slowest query.
- **Click** a line to open its page in the dashboard.

![Calls, averages and errors above the methods of a service](docs/service.png)

A method with no line has no data in the time range. That can also mean its calls were not recorded, so it never means "unused".

## Set up

1. Have a service reporting to NestJS Observe on a paid plan.
2. Open its folder and run **NestJS Observe: Sign In**. Your browser opens and asks you to approve read-only access.
3. The application is matched by name. When no name matches, you pick it once per workspace.

The status bar item has the time range (1 hour, 24 hours or 7 days), the on/off switch and sign out.

## What is sent

**Your code never leaves your machine.** It is read on your machine, and the extension sends only:

- the names of the classes in the TypeScript file you have open, if your project uses NestJS;
- the paths its routes may have, such as `/api/orders/:id`;
- when you hover a method: its name, its class, and its route;
- the project, application and time range you chose;
- when you sign in: your editor's name and the address that brings you back to it.

No code, file names, folder names or values are sent. **NestJS Observe: Show What Is Sent for This File** shows the request for the open file:

![The page that shows what is sent for the open file](docs/what-is-sent.png)

The sign-in token is read-only, lasts 90 days and is kept in your editor's secret storage. Remove it with **Sign Out**, and revoke it in the dashboard under **MCP tokens**. Nothing is requested while you type or in the background: the extension asks when you open, save or return to a file, at most once every five minutes for the same file.

## Reading the numbers

- **`≥ 120 calls/h`** means part of the traces were not kept, by a sampling rule or your plan's limits. Calls are then the least there was, and averages lean slow. Routes are always counted in full.
- **`skipSpans`, `tracesSampleRate`** and similar options in your app's SDK thin out traces before Observe sees them. The extension cannot tell, so method counts read low.
- **Classes with the same name** in one application have their numbers added together. The hover says so.

## Not shown

- methods inherited from a parent class, above the parent's code
- arrow functions assigned to properties, and `#private` methods
- routes with a custom operation id
- queue, cron and microservice handlers get method numbers, not job numbers

If routes show no numbers, your app probably mounts them under a prefix the extension could not read, for example with `RouterModule`. Set `nestjsObserve.routePrefix`.

## License

[MIT](LICENSE)
