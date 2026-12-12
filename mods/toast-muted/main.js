// Derived from the shipped toast mod in herdrdev/herdr-app (Apache-2.0).
// Closes notification overlays synchronously on init without a 1-frame flash.
import { View, div } from "gpui-kit";
import { checking, closeOverlay, props } from "herdr";

export default class MutedToast extends View {
  init() {
    if (checking()) return;
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  render() {
    if (!checking()) {
      const id = props()?.overlay;
      if (id) closeOverlay(id);
    }
    return div().size(0).opacity(0);
  }
}
