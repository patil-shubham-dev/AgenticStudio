// The semantic view-tabs facade upstream ships as generated/view-tabs/index.js.
// This tree's generated slice is policed by tests/view-tabs-manifest.test.mjs (the directory must hold exactly the
// manifest's modules), so the facade lives here and re-exports the manifest's published names from their files.
// Upstream's facade also carries the sessions components; add their published names here when a consumer needs them.
export {ViewTabBar,useViewTabIconSize,viewTabSizes,viewTabLabels,ViewTab,ViewTabOverflowItem,ViewTabOverflowMenu,useViewTabOverflow} from "./generated/view-tabs/cfe7c4b3b-CP-IQXj8.js";
export {DirectionContext,useDirection} from "./generated/view-tabs/vendor-frame-DfPJ1QmD.js";
export {CdsDensityContext,CdsDropdown} from "./generated/view-tabs/shared-frame-BfjMqbuN.js";
