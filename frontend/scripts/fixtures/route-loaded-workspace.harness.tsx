// Harness for scripts/route-loaded-workspace.browser.test.mjs: the REAL ContentContainer, Workspace tab
// stack, workspace store, navigation helpers and route-screen registration (lib/workspace/route-screens.tsx),
// with a small stand-in for Next's router (stubbed @/lib/app-navigation): it records router.replace, and
// window.__commit(path) plays Next committing a navigation — the URL, the route-tree segments and the
// route's children (the generated-template shape for route-loaded screens, a plain page otherwise).
import * as React from "react";
import { createRoot } from "react-dom/client";
import { ContentContainer } from "@/app/[company]/(auth)/components/contentContainer";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { WorkspaceRouteScreen, registerRouteScreen, isRouteScreenRegistered } from "@/lib/workspace/route-screens";

const w = window as any;
w.__mounts = {} as Record<string, number>;
const countMount = (name: string) => { w.__mounts[name] = (w.__mounts[name] ?? 0) + 1; };

/** A screen with an input (its unsaved state) that counts its mounts. */
function makeScreen(name: string) {
  return function Screen() {
    React.useEffect(() => { countMount(name); }, []);
    return <div data-testid={`screen-${name}`}><span>{name}</span><input aria-label={`${name} input`} defaultValue="" /></div>;
  };
}
const Dashboard = makeScreen("dashboard");
const ClassicA = makeScreen("a");
const PageP = makeScreen("p");
const PageQ = makeScreen("q");
const PageBroken = makeScreen("broken");
w.__ClassicA = ClassicA;
w.__brokenFails = true;

/** The generated template.tsx shape, for one route-loaded screen. */
const template = (path: string, Screen: React.ComponentType) => (page: React.ReactNode) => <WorkspaceRouteScreen path={path} Screen={Screen}>{page}</WorkspaceRouteScreen>;
function Throws(): React.ReactNode { throw new Error("Module failed to compile"); }

/** What Next renders below the (auth) layout for a route (the route tree). */
function routeTree(path: string): React.ReactNode {
  switch (path) {
    case "/default": return <Dashboard />;
    case "/p": return template("/p", PageP)(<PageP />);
    case "/q": return template("/q", PageQ)(<PageQ />);
    case "/broken": return w.__brokenFails ? <Throws /> : template("/broken", PageBroken)(<PageBroken />);
    case "/p/record/5": return template("/p", PageP)(<div data-testid="record-page">record 5</div>); // a record route nested under /p
    default: return <div data-testid="unknown-route">{path}</div>;
  }
}

function Root() {
  const tree = (w.__useNav as () => { tree: string })().tree;
  return <ContentContainer>{routeTree(tree)}</ContentContainer>;
}

w.__api = { navigateOrOpenTab, store: useWorkspaceStore, registerRouteScreen, isRouteScreenRegistered };
createRoot(document.getElementById("root")!).render(<Root />);
