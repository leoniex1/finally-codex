import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { vi } from "vitest";
afterEach(cleanup);
class MockEventSource { static CLOSED=2; static instances:MockEventSource[]=[]; readyState=1; onopen:((e:Event)=>void)|null=null; onerror:((e:Event)=>void)|null=null; onmessage:((e:MessageEvent)=>void)|null=null; constructor(public url:string){MockEventSource.instances.push(this)} close(){this.readyState=2} }
vi.stubGlobal("EventSource",MockEventSource);
class RO { observe(){} unobserve(){} disconnect(){} }
vi.stubGlobal("ResizeObserver",RO);
Element.prototype.scrollIntoView=vi.fn();
