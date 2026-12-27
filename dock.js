'use strict';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Fav from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Compat from './compat.js';

import Shell from 'gi://Shell';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import { Dash } from 'resource:///org/gnome/shell/ui/dash.js';

import { TintEffect } from './effects/tint_effect.js';
import { MonochromeEffect } from './effects/monochrome_effect.js';

import { DockIcon, DockItemContainer, DockBackground } from './dockItems.js';
import { DockItemList } from './dockItemMenu.js';
import { AutoHide } from './autohide.js';
import { Animator } from './animator.js';
import { live } from './probe.js';
import {
  get_distance_sqr,
  get_distance,
  isInRect,
  isOverlapRect,
  getDownloadsDir,
} from './utils.js';

const Point = Graphene.Point;


export const DockPosition = {
  BOTTOM: 'bottom',
  LEFT: 'left',
  RIGHT: 'right',
  TOP: 'top',
};

export const DockAlignment = {
  CENTER: 'center',
  START: 'start',
  END: 'end',
};

const PREVIEW_FRAMES = 64;
const ANIM_DEBOUNCE_END_DELAY = 750;

const MIN_SCROLL_RESOLUTION = 4;
const MAX_SCROLL_RESOLUTION = 10;

export let Dock = GObject.registerClass(
  {},
  class DashToDock extends St.Widget {
    _init(params) {
      super._init({
        // name: 'd2daDock',
        name: 'dashtodockContainer',
        style_class: 'bottom',
        reactive: false,
        track_hover: false,
        width: 0,
        height: 0,
        clip_to_allocation: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        offscreen_redirect: Clutter.OffscreenRedirect.ALWAYS,
      });

      this.extension = params.extension;
      live('dock', 1);
      this.connect('destroy', () => live('dock', -1));

      this._alignment = DockAlignment.CENTER;
      this._monitorIndex = Main.layoutManager.primaryIndex;
      this._needsLayout = true;

      this._background = new DockBackground({ name: 'd2daBackground' });
      this.add_child(this._background);

      // for blur-my-shell
      this._slider = {
        // connect: () => false,
        get_child: () => {
          return this;
        },
        get_parent: () => {
          return this;
        },
      };

      // pretend to be Dash-to-Dock
      // required by blur-my-shell to find the dash upon disabling
      this.fake_dash = new St.Widget({ name: 'dash' });
      this.fake_dash.has_allocation = () => { return true; };
      this.add_child(this.fake_dash);
      this.fake_dash_background = new St.Widget({
        name: 'd2daFakeDashBackground',
        style_class: 'dash-background',
      });
      this.fake_dash.connect = () => false;
      this.fake_dash_background.connect = () => false;
      this.fake_dash.add_child(this.fake_dash_background);
      this.fake_dash._background = this.fake_dash_background;
      this.fake_dash.visible = false;

      this.renderArea = new St.Widget({
        name: 'DockRenderArea',
        offscreen_redirect: Clutter.OffscreenRedirect.ALWAYS,
        reactive: false,
        track_hover: false,
        x_expand: true,
        y_expand: true,
      });
      this.renderArea.opacity = 0;

      this.add_child(this.renderArea);

      this._scrollCounter = 0;

      this.animator = new Animator();
      this.animator.dock = this;
      this.animator.extension = this.extension;
      this.animator.enable();

      this.autohider = new AutoHide();
      this.autohider.dock = this;
      this.autohider.extension = this.extension;
      if (this.extension.autohide_dash) {
        this.autohider.enable();
      }

      this.struts = new St.Widget({
        name: 'DockStruts',
        offscreen_redirect: Clutter.OffscreenRedirect.ALWAYS,
      });
      this.dwell = new St.Widget({
        name: 'DockDwell',
        reactive: true,
        track_hover: true,
        offscreen_redirect: Clutter.OffscreenRedirect.ALWAYS,
      });
      this.dwell.connectObject(
        'motion-event',
        this.autohider._onMotionEvent.bind(this.autohider),
        'enter-event',
        this.autohider._onEnterEvent.bind(this.autohider),
        'leave-event',
        this.autohider._onLeaveEvent.bind(this.autohider),
        this
      );

      this.add_child(this.createDash());
    }

    destroy() {
      if (!this._destroyed) {
        this._destroyed = true;
        this.undock();
        this.cancelAnimations();
        this.destroyDash();

        // before super.destroy() takes renderArea with it
        this.animator.destroy();
        this.animator = null;

        this.autohider.disable();
        this.autohider.dock = null;
        this.autohider.extension = null;
        this.autohider = null;

        // struts and dwell are chrome actors, not children
        this.dwell.disconnectObject(this);
        this.struts.destroy();
        this.dwell.destroy();
        this.struts = null;
        this.dwell = null;
        this._slider = null;
      }
      super.destroy();
    }

    destroyDash() {
      if (this._showDashId) {
        GLib.source_remove(this._showDashId);
        this._showDashId = 0;
      }
      if (this.dash) {
        // the list may point at a downloads item that goes with the dash
        this._destroyList();

        // every item, also those _findIcons() skips (hidden non-favorites)
        let box = Compat.getDashBox(this.dash);
        [
          ...(box?.get_children() ?? []),
          ...(this._extraIcons?.get_children() ?? []),
          Compat.getDashShowAppsIcon(this.dash),
        ].forEach((c) => {
          if (c) this._cleanupIcon(c);
        });

        // Shell's Dash disconnects its AppSystem/AppFavorites/overview
        // handlers (connectObject) and its ctrl-alt-tab group on destroy
        this.dash.destroy();
        this.dash = null;
        this._extraIcons = null;
        this._separator = null;
        this._icons = null;
        this._dashItems = [];
        this._separators = [];
        this._hoveredIcon = null;
        this._lastHoveredIcon = null;
        this._nearestIcon = null;
        this._dragged = null;
        this._dragging = false;
        this._trashIcon = null;
        this._recentFilesIcon = null;
        this._downloadsIcon = null;
      }
    }

    recreateDash() {
      this._hidden = false;
      this.opacity = 0;
      this.renderArea.opacity = 0;
      this.add_child(this.createDash());
      this._icons = null;
      this._trashIcon = null;
      this._recentFilesIcon = null;
      this._downloadsIcon = null;
      this._needsLayout = true;
      this.relayout(true);
      this._beginAnimation();
    }

    createItem(appOrPath, id) {
      let params = {};
      if (typeof appOrPath === 'string') {
        params.appinfo_filename = appOrPath;
      } else if (appOrPath) {
        params.app = appOrPath;
      }
      if (id) {
        params.id = id;
      }
      let item = new DockItemContainer(params);
      item.dock = this;
      if (item._menu) {
        item._menu._onActivate = () => {
          this._maybeBounce(item);
        };
      }
      this._extraIcons.add_child(item);
      return item;
    }

    dock() {
      if (!this.dash) {
        this.add_child(this.createDash());
      }
      this.animator.enable();
      this._fillDashHidden();
      this.addToChrome();
      // else once it is shown
      if (!this._showDashId) {
        this.relayout(true);
        this._beginAnimation();
      }
    }

    // Whenever a box gets a first or last child, the shell styles that child
    // again with all it contains. For a dash that is filled on screen this
    // adds up to a visible hang. So fill it hidden, then show it one icon at
    // a time when the shell is idle, which lets frames through in between.
    // None of this can be seen, as the dash itself is transparent.
    _fillDashHidden() {
      if (this._showDashId || !Compat.fillDash(this.dash)) return;
      this.dash.hide();

      let icons = null;
      // the boxes mark their first and last children in idle callbacks of
      // the same priority, which come first
      this._showDashId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        if (!icons) {
          this.relayout(true);
          icons = this._findIcons().filter((icon) => icon.visible);
          // not hide() and show(): the latter is the shell's own animation
          icons.forEach((icon) => {
            icon.visible = false;
          });
          return GLib.SOURCE_CONTINUE;
        }

        if (!this.dash.visible) {
          this.dash.show();
          return GLib.SOURCE_CONTINUE;
        }

        if (icons.length) {
          icons.shift().visible = true;
          return GLib.SOURCE_CONTINUE;
        }

        this._showDashId = 0;
        this.relayout(true);
        this._beginAnimation();
        return GLib.SOURCE_REMOVE;
      });
    }

    undock() {
      this._destroyList();
      this._endAnimation();
      this._removeIconEffect();
      this.autohider.disable();
      this.removeFromChrome();
      this.animator.disable();

      // autohider.disable() -> show() -> slideIn() may re-arm these
      this.extension._hiTimer?.cancel(this._animationSeq);
      this.extension._loTimer?.cancel(this.debounceEndSeq);
      this.extension._loTimer?.cancel(this._debounceBeginAnimateSeq);
      this._animationSeq = null;
      this.debounceEndSeq = null;
      this._debounceBeginAnimateSeq = null;
    }

    activateTargetIcon(target, button = 1) {
      if (!target) return false;
      let showAppsIcon = Compat.getDashShowAppsIcon(this.dash);
      if (showAppsIcon && target === showAppsIcon) {
        Compat.showOverviewApps(Main.overview);
        return true;
      }
      if (target._onClick) {
        let now = Date.now();
        if (!target._lastClickTime || now - target._lastClickTime > 1000) {
          target._lastClickTime = now;
          target._onClick();
        }
        return true;
      }
      if (target._appwell) {
        let now = Date.now();
        if (target._lastAppwellClickTime && now - target._lastAppwellClickTime < 500) {
          return true;
        }
        target._lastAppwellClickTime = now;
        if (!target._menu) {
          this._maybeBounce(target);
        }
        this._maybeMinimizeOrMaximize(target._appwell.app, button);
        if (target._appwell._activate) {
          target._appwell._activate(button);
        } else if (target._appwell.activate) {
          target._appwell.activate(button);
        }
        return true;
      }
      return false;
    }

    _onButtonPressEvent(evt) {
      return Clutter.EVENT_PROPAGATE;
    }

    _onMotionEvent(evt) {
      if (!this._monitor.inFullscreen) {
        this._beginAnimation();
      }
      this.autohider._debounceCheckHide();
      return Clutter.EVENT_PROPAGATE;
    }
    _onEnterEvent(evt) {
      if (!this._monitor.inFullscreen) {
        this._beginAnimation();
      }
      return Clutter.EVENT_PROPAGATE;
    }
    _onLeaveEvent(evt) {
      this.autohider._debounceCheckHide();
      this._debounceEndAnimation();
      return Clutter.EVENT_PROPAGATE;
    }

    _debouncedBeginAnimation() {
      this.dash.opacity = 255;

      // this elaborate hack - mitigates nvim's "create window when deleting! hmmp"
      if (!this._debounceBeginAnimateSeq) {
        this._debounceBeginAnimateSeq = this.extension._loTimer.runDebounced(
          () => {
            this._beginAnimation();
            this.autohider._debounceCheckHide();
          },
          400,
          'debounceBeginAnimate'
        );
      } else {
        this.extension._loTimer.runDebounced(this._debounceBeginAnimateSeq);
      }
    }

    _onFocusWindow(evt) {
      // this._debouncedBeginAnimation();
      this._beginAnimation();
      this.autohider._debounceCheckHide();
      return Clutter.EVENT_PROPAGATE;
    }
    _onFullScreen() {
      // this._debouncedBeginAnimation();
      this._beginAnimation();
      this.autohider._debounceCheckHide();
      return Clutter.EVENT_PROPAGATE;
    }
    _onRestacked() {
      // this._debouncedBeginAnimation();
      this._beginAnimation();
      this.autohider._debounceCheckHide();
      return Clutter.EVENT_PROPAGATE;
    }
    _onAppsChanged(evt) {
      this._favorite_ids = Compat.getFavoriteAppIds(Fav.getAppFavorites());
      this._icons = null;
      this._needsLayout = true;
      this._fast_forward = 20;
      // this._debouncedBeginAnimation();
      this._beginAnimation();
      this.autohider._debounceCheckHide();
      return Clutter.EVENT_PROPAGATE;
    }
    _onMonitorsChanged() {
      this._needsLayout = true;
      this.relayout();
    }
    _onClock() {
      this._clock?.redraw();
    }
    _onCalendar() {
      this._calendar?.redraw();
    }

    _createEffect(idx) {
      let effect = null;
      switch (idx) {
        case 1: {
          effect = new TintEffect({
            name: 'color',
            color: this.extension.icon_effect_color,
          });
          effect.preload(this.extension.path);
          break;
        }
        case 2: {
          effect = new MonochromeEffect({
            name: 'color',
            color: this.extension.icon_effect_color,
          });
          effect.preload(this.extension.path);
          break;
        }
      }
      return effect;
    }

    _effectTargets() {
      return [this.renderArea, this._list?._box];
    }

    _updateIconEffect() {
      let targets = this._effectTargets();
      targets.forEach((target) => {
        if (!target) return;
        target.remove_effect_by_name('icon-effect');
        let effect = this._createEffect(this.extension.icon_effect);
        if (effect) {
          effect.color = this.extension.icon_effect_color;
          target.add_effect_with_name('icon-effect', effect);
        }
        target.iconEffect = effect;
      });
    }

    _removeIconEffect() {
      this._effectTargets().forEach((target) => {
        if (!target) return;
        target.remove_effect_by_name('icon-effect');
        target.iconEffect = null;
      });
    }

    _updateIconEffectColor(color) {
      let targets = this._effectTargets();
      targets.forEach((target) => {
        try {
          if (target && target.iconEffect) {
            target.iconEffect.color = color;
          }
        } catch(err) {
          // console.log(err)
        }
      });
    }

    slideIn() {
      if (this._hidden) {
        this._hidden = false;
        this._beginAnimation();
      }
    }

    slideOut() {
      if (this._list && this._list.visible) {
        return;
      }
      if (!this._hidden) {
        this._hidden = true;
        this._beginAnimation();
      }
    }

    getMonitor() {
      this._monitorIndex = this.extension._queryDisplay(this._monitorIndex);
      let m =
        Main.layoutManager.monitors[this._monitorIndex] ||
        Main.layoutManager.primaryMonitor;
      this._monitor = m;
      return m;
    }

    createDash() {
      this._pauseAllBounce(1500);
      if (this.dash) {
        this.destroyDash();
      }

      this.Dash = Dash;
      let dash = new Dash();
      live('dash', 1);
      dash.connect('destroy', () => live('dash', -1));

      Compat.setupDashProxy(dash);

      this.dash = dash;
      let dashBg = Compat.getDashBackground(this.dash);
      if (dashBg) {
        dashBg.visible = false;
        if (dashBg.first_child && !dashBg.first_child.name) {
          dashBg.first_child.name = 'd2daDashSizerBox';
        }
      }
      let dashBox = Compat.getDashBox(this.dash);
      if (dashBox) {
        dashBox.clip_to_allocation = false;
        dashBox.connectObject(
          'child-added', () => {
            this._icons = null;
            this._needsLayout = true;
            this._beginAnimation();
          },
          'child-removed', () => {
            this._icons = null;
            this._needsLayout = true;
            this._beginAnimation();
          },
          this
        );
      }

      this._extraIcons = new St.BoxLayout({
        name: 'd2daExtraIcons',
      });
      this._extraIcons.connectObject(
        'child-added', () => {
          this._icons = null;
          this._needsLayout = true;
          this._beginAnimation();
        },
        'child-removed', () => {
          this._icons = null;
          this._needsLayout = true;
          this._beginAnimation();
        },
        this
      );
      if (dashBox) {
        dashBox.add_child(this._extraIcons);
      }

      // null these - needed when calling recreateDash
      this._trashIcon = null;

      this._separator = new St.Widget({
        name: 'd2daSeparator',
        style_class: 'dash-separator',
        y_align: Clutter.ActorAlign.CENTER,
        height: 48,
      });
      this._extraIcons.add_child(this._separator);

      this.dash.reactive = true;
      this.dash.track_hover = true;
      this.dash.connectObject(
        'scroll-event',
        this._onScrollEvent.bind(this),
        'button-press-event',
        this._onButtonPressEvent.bind(this),
        'motion-event',
        this._onMotionEvent.bind(this),
        'enter-event',
        this._onEnterEvent.bind(this),
        'leave-event',
        this._onLeaveEvent.bind(this),
        'destroy',
        () => {},
        this
      );

      this.dash.opacity = 0;
      return dash;
    }

    addToChrome() {
      if (this._onChrome) {
        return;
      }

      this._updateIconEffect();

      Main.layoutManager.addChrome(this.struts, {
        affectsStruts: !this.extension.autohide_dash,
        trackFullscreen: false,
      });

      Main.layoutManager.addChrome(this, {
        affectsStruts: false,
        // affectsInputRegion: false,
        trackFullscreen: true,
      });

      Main.layoutManager.addChrome(this.dwell, {
        affectsStruts: false,
        // affectsInputRegion: false,
        trackFullscreen: false,
      });

      this._onChrome = true;
    }

    removeFromChrome() {
      if (!this._onChrome) {
        return;
      }
      Main.layoutManager.removeChrome(this.struts);
      Main.layoutManager.removeChrome(this);
      Main.layoutManager.removeChrome(this.dwell);
      this._onChrome = false;
      this._removeIconEffect();
    }

    isVertical() {
      return (
        this._position == DockPosition.LEFT ||
        this._position == DockPosition.RIGHT
      );
    }

    // Pure function of settings + monitor scale: same inputs, same output,
    // no matter whether relayout() already ran or the dash is populated.
    // (Before, an unset _scaleFactor made upscale NaN -> 1, so callers
    // running ahead of relayout() got half the size of later calls.)
    _preferredIconSize() {
      let preferredIconSizes = this._preferredIconSizes;
      if (!preferredIconSizes) {
        preferredIconSizes = [32];
        for (let i = 16; i <= 128; i += 4) {
          preferredIconSizes.push(i);
        }
        this._preferredIconSizes = preferredIconSizes;
      }

      let scaleFactor =
        this._scaleFactor ||
        this._monitor?.geometry_scale ||
        this.getMonitor()?.geometry_scale ||
        1;

      //! why the need for upscaling
      // does scaleFactor go beyond 2x? never below 1
      let upscale = Math.max(1, 1 + (2 - scaleFactor));

      // icon_size == 1.0 used to index past the end and fall back to 64
      let idx = Math.floor((this.extension.icon_size || 0) * preferredIconSizes.length);
      idx = Math.min(preferredIconSizes.length - 1, Math.max(0, idx));

      let iconSize = upscale * (preferredIconSizes[idx] || 64);
      iconSize *= this.extension.scale || 1;

      if (this.extension._config?.icon_size) {
        iconSize = this.extension._config.icon_size;
      }

      return iconSize;
    }

    // Number of items the dock is sized for. App items come from the app
    // model (what the Shell Dash _redisplay() will show), not from the actors
    // present right now - so the size does not depend on when the Dash
    // populates, or on items still animating out. Non-app items (extra
    // icons, showApps) are ours and created synchronously.
    _layoutIconCount() {
      let icons = this._icons ?? [];
      let dashBox = Compat.getDashBox(this.dash);
      let others = icons.filter(
        (c) => !(c._appwell && c.get_parent?.() === dashBox)
      ).length;

      let apps = 0;
      try {
        let favorites = Fav.getAppFavorites().getFavoriteMap();
        apps = Object.keys(favorites).length;
        if (!this.extension.favorites_only) {
          apps += Shell.AppSystem.get_default()
            .get_running()
            .filter((app) => !(app.get_id() in favorites)).length;
        }
      } catch {
        // fall back to the actors found
        return icons.length;
      }
      return apps + others;
    }

    // Structure for dash icon container widgets - g42,g43,g44,g45,g46
    /**
     *  DashItemContainer
     *    > child (DashIcon[appwell])
     *      > .icon (IconGrid)
     *        > .icon (StIcon)
     *      > ._dot
     *    > .label
     *
     *  ShowAppsIcon extends DashItemContainer
     *    > .icon (IconGrid)
     *      > .icon
     *    > ._iconActor
     */

    // Helper: robustly get the StIcon from a DashIcon/AppIcon instance
    // Supports both GNOME 46 (old) and GNOME 50 (new) structures
    _getStIconFromAppwell(appwell) {
      return Compat.getStIcon(appwell);
    }

    _inspectIcon(c) {
      if (!c.visible) return false;

      // being removed by the Shell Dash (eases scale to 0, then destroys);
      // collapse it now so layout already matches the final state
      if (c.animatingOut) {
        c.width = 0;
        c.height = 0;
        c.style = '';
        return false;
      }

      /* release any reference once destroyed */
      if (!c._destroyConnectId) {
        c._destroyConnectId = c.connect('destroy', () => {
          this._icons = null;
          this._needsLayout = true;
          c._label = null;
          c._icon = null;
          c._appwell = null;
          c._renderer = null;
          c._badge = null;
          c._dots = null;
          c._showLabel = null;
        });
      }

      /* separator */
      c._cls = c._cls || c.get_style_class_name();
      if (c._cls === 'dash-separator') {
        this._separators.push(c);
        this._dashItems.push(c);
        c.visible = true;
        c.style = 'margin-left: 8px; margin-right: 8px;';
        return false;
      }

      /* ShowAppsIcon */
      if (c.icon /* BaseIcon or old IconGrid */) {
        let stIcon = Compat.getStIcon(c) ?? c.icon.icon;
        if (stIcon) {
          c._icon = stIcon;
          // GNOME 50: child is toggleButton; GNOME 46: child is the button directly
          c._button = c.child;
          try {
            c.icon.style = 'background-color: transparent !important;';
          } catch (err) {
            // ignore
          }
        }
      }

      /* DashItemContainer */
      if (c.child /* DashIcon/AppIcon */) {
        let appwell = c.child;
        let stIcon = null;
        if (appwell.icon /* BaseIcon or old IconGrid */) {
          stIcon = Compat.getStIcon(appwell) ?? appwell.icon.icon;
        }
        if (stIcon) {
          c._grid = appwell.icon; // BaseIcon or old IconGrid
          c._icon = stIcon;
          c._appwell = appwell;
          if (c._appwell) {
            c._appwell.visible = true;
            c._dot = c._appwell._dot;

            let appId = Compat.getAppId(c._appwell);

            // hide icons if favorites only
            if (
              !c.custom_icon &&
              this._favorite_ids &&
              !this._favorite_ids.includes(appId)
            ) {
              if (this.extension.favorites_only) {
                c._appwell.visible = false;
                c.width = -1;
                c.height = -1;
                return false;
              } else if (!c._found) {
                c._found = true;
              }
            }
          }
          if (c._dot) {
            c._dot.opacity = 0;
          }
        }
      }

      if (c._icon) {
        // renderer takes care of displaying an icon
        c._icon.opacity = 0;
        c._label = c.label;

        if (c._label && !c._destroyLabelConnectId) {
          c._destroyLabelConnectId = c._label.connect('destroy', () => {
            c._label = null;
          });
        }

        // limitation: vertical layout cannot do apps_icon_front
        if (
          c == Compat.getDashShowAppsIcon(this.dash) &&
          this.extension.apps_icon_front &&
          !this.isVertical()
        ) {
          this._icons.unshift(c);
          this._dashItems.unshift(c);
        } else {
          this._icons.push(c);
          this._dashItems.push(c);
        }
        return true;
      }

      return false;
    }

    _cleanupIcon(c) {
      // clock/calendar from services.updateIcon; animator.disable() may
      // already have unparented it, so destroy regardless of parent
      let image = c._image;
      if (image) {
        c._image = null;
        c._clock = null;
        c._calendar = null;
        if (this._clock === image) this._clock = null;
        if (this._calendar === image) this._calendar = null;
        image.destroy();
      }
      // DockItemContainer menu; idempotent, also run on the item's own destroy
      c._destroyMenu?.();
      // c._label is owned by the Shell DashItemContainer (destroyed with it)
      if (c._label) {
        let p = c._label.get_parent();
        if (p) {
          p.remove_child(c._label);
        }
      }
      c._renderer = null;
      c._badge = null;
      c._dots = null;
      c._showLabel = null;
      this._needsLayout = true;
    }

    _findIcons() {
      if (!this.dash) {
        this._icons = null;
        return [];
      }

      let dashBox = Compat.getDashBox(this.dash);

      if (this._icons && !this._dragging) {
        let _boxIconsLength = dashBox?.get_children().length ?? 0;
        if (_boxIconsLength != this._boxIconsLength) {
          this._icons = null;
          this._needsLayout = true;
        }
        this._boxIconsLength = _boxIconsLength;
        if (this._extraIcons) {
          let _extraIconsLength = this._extraIcons.get_children().length;
          if (_extraIconsLength != this._extraIconsLength) {
            this._icons = null;
            this._needsLayout = true;
          }
          this._extraIconsLength = _extraIconsLength;
        }
        // removal starts with animateOutAndDestroy(); child-removed only
        // fires ~200ms later on destroy
        if (this._icons?.some((c) => c.animatingOut)) {
          this._icons = null;
          this._needsLayout = true;
        }
      }

      if (this._icons) {
        // use icons cache
        return this._icons;
      }

      // favorites_only filtering in _inspectIcon needs these
      if (!this._favorite_ids) {
        this._favorite_ids = Compat.getFavoriteAppIds(Fav.getAppFavorites());
      }

      this._dashItems = [];
      this._separators = [];
      this._icons = [];

      //--------------------
      // find favorites and running apps icons
      //--------------------
      dashBox?.get_children().forEach((icon) => {
        this._inspectIcon(icon);
      });

      // hack: sometimes the Dash creates more than one separator
      // workaround - remove all separators in such situation
      //! pinpoint the cause of the errors
      if (this._separators.length > 1) {
        while (this._separators.length > 0) {
          dashBox?.remove_child(this._separators[0]);
          this._separators.shift();
        }
      }

      // hide separator between running apps and favorites - if not needed
      if (this.extension.favorites_only) {
        if (this._separators.length) {
          this._separators[0].visible = false;
          this._separators = [];
        }
      } else {
        if (this._separators.length) {
          this._separators[0].visible = true;
        }
      }

      //--------------------
      // find custom icons (trash, mounts, downloads, etc...)
      //--------------------
      if (this._extraIcons) {
        this._extraIcons.get_children().forEach((icon) => {
          this._inspectIcon(icon);
        });
        this._extraIcons.visible = this._extraIcons.get_children().length > 1;
      }

      //--------------------
      // find the showAppsIcon
      //--------------------
      let showAppsIcon = Compat.getDashShowAppsIcon(this.dash);
      if (showAppsIcon) {
        showAppsIcon.visible = this.extension.apps_icon;
        if (this._inspectIcon(showAppsIcon)) {
          let icon = showAppsIcon._icon;
          if (!icon._connected) {
            icon._connected = true;
            icon.connectObject(
              'button-press-event',
              () => {
                let target =
                  this.animated && (this._nearestIcon || this._hoveredIcon)
                    ? this._nearestIcon || this._hoveredIcon
                    : null;
                if (target && target !== showAppsIcon) {
                  this.activateTargetIcon(target, 1);
                  return Clutter.EVENT_STOP;
                }
                Compat.showOverviewApps(Main.overview);
                return Clutter.EVENT_STOP;
              },
              'enter-event',
              () => {
                showAppsIcon.showLabel();
              },
              'leave-event',
              () => {
                showAppsIcon.hideLabel();
              },
              this
            );
          }
        }
      }

      let noAnimation = !this.extension.animate_icons_unmute;

      let pv = new Point();
      pv.x = 0.5;
      pv.y = 0.5;
      this._icons.forEach((c) => {
        if (!c._showLabel && c.showLabel) {
          c._showLabel = c.showLabel;
          c.showLabel = () => {
            if (this.extension.hide_labels) {
              return;
            }
            if (c._label) {
              c._showLabel();
              try {
                this.animator?.alignLabel(c);
              } catch (err) {
                console.error('d2da: alignLabel on showLabel', err);
              }
            }
          };
        }
        c._icon.track_hover = true;
        c._icon.reactive = true;
        c._icon.pivot_point = pv;
        if (c._button) {
          c._button.reactive = noAnimation;
          c._button.track_hover = noAnimation;
          c.toggle_mode = false;
        }
        if (c._grid) {
          // c._grid.style = noAnimation ? '' : 'background: none !important;';
          c._grid.style = 'background: none !important;';
        }
        if (c._appwell && !c._appwell._activate) {
          c._appwell._activate = c._appwell.activate;
          c._appwell.activate = (button) => {
            try {
              let target =
                this.animated && (this._nearestIcon || this._hoveredIcon)
                  ? this._nearestIcon || this._hoveredIcon
                  : c;
              this.activateTargetIcon(target, button);
            } catch (e) {
              console.error('d2da: appwell activate', e);
            }
          };
        }
        let icon = c._icon;
        if (icon && !icon._destroyConnectId) {
          icon._destroyConnectId = icon.connect('destroy', () => {
            this._cleanupIcon(c);
          });
        }
        let { _draggable } = c.child;
        if (_draggable && !_draggable._dragBeginId) {
          _draggable._dragBeginId = _draggable.connect('drag-begin', () => {
            this._dragging = true;
            this._dragged = icon;
          });
          _draggable._dragEndId = _draggable.connect('drag-end', () => {
            this._dragging = false;
            this._icons = null;
            this._needsLayout = true;
          });
        }
      });

      // link list the dash items
      //! optimize this. there has to be a better way to get the separators _prev and _next
      let prev = null;
      this._dashItems.forEach((c) => {
        if (prev) {
          prev._next = c;
        }
        c._prev = prev;
        prev = c;
      });

      return this._icons;
    }

    _updateExtraIcons() {
      if (!this._extraIcons) {
        return;
      }

      // check these intermittently!
      //---------------
      // the mount icons
      //---------------
      {
        let extras = [...this._extraIcons.get_children()];
        let extraMountIds = extras.map((e) => e._mountId || e._mountPath);
        let mountApps = this.extension.services?.mountApps || {};
        let mountedIds = Object.keys(mountApps);

        extras.forEach((extra) => {
          if (!extra._mountType) {
            return;
          }
          let id = extra._mountId || extra._mountPath;
          if (!mountedIds.includes(id)) {
            extra.destroy();
            this._icons = null;
            this._needsLayout = true;
          }
        });

        mountedIds.forEach((mountId) => {
          if (!extraMountIds.includes(mountId)) {
            let app = mountApps[mountId];
            let mountedIcon = this.createItem(app, mountId);
            mountedIcon._mountType = true;
            mountedIcon._mountId = mountId;
            mountedIcon._mountPath = mountId;
            this._icons = null;
            this._needsLayout = true;
          }
        });
      }

      //---------------
      // the folder icons
      //---------------
      //! add explanations
      const downloadsPath =
        this.extension.services?._downloadsDir?.get_path() ||
        getDownloadsDir();

      let folders = [
        {
          icon: '_recentFilesIcon',
          folder: 'recent:///',
          //! find a way to avoid this
          path: `${this.extension.path}/apps/recents-dash2dock-lite.desktop`,
          // not ready for prime time
          // does not work on gnome 43 (debian)
          show: false, // this.extension.documents_icon,
          prepare: this.extension.services.checkRecents.bind(
            this.extension.services
          ),
          items: '_recentFiles',
          itemsLength: '_recentFilesLength',
          cleanup: (() => {
            // this.extension.services._recentFiles = null;
          }).bind(this),
        },
        {
          icon: '_downloadsIcon',
          folder: downloadsPath,
          path:
            this.extension.services?.folderApps?.downloads ||
            this.extension.services?.setupFolderIcon?.(
              'downloads',
              'Downloads',
              'folder-downloads',
              downloadsPath
            ),
          show: this.extension.downloads_icon,
          items: '_downloadFiles',
          itemsLength: '_downloadFilesLength',
          prepare: (() => {
            this.extension.services._debounceCheckDownloads();
          }).bind(this),
          cleanup: () => {},
        },
      ];

      folders.forEach((f) => {
        if (!this[f.icon] && f.show) {
          this[f.icon] = DockItemList.createItem(this, f);
          this._icons = null;
          this._needsLayout = true;
        } else if (this[f.icon] && !f.show) {
          // unpin downloads icon; the list may be showing its files
          this._destroyList();
          this[f.icon].destroy();
          this[f.icon] = null;
          this._icons = null;
          this._needsLayout = true;
        }
        f.cleanup();
      });

      //---------------
      // the trash icon
      //---------------
      if (!this._trashIcon && this.extension.trash_icon) {
        // pin trash icon
        let trashApp =
          this.extension.services?.trashApp ||
          this.extension.services?.setupTrashIcon?.();
        this._trashIcon = this.createItem(trashApp, '_trashIcon');
        this._icons = null;
        this._needsLayout = true;
      } else if (this._trashIcon && !this.extension.trash_icon) {
        // unpin trash icon
        this._trashIcon.destroy();
        this._trashIcon = null;
        this._icons = null;
        this._needsLayout = true;
      } else if (this._trashIcon && this.extension.trash_icon) {
        // move trash icon to the end
        if (this._extraIcons.last_child != this._trashIcon) {
          this._extraIcons.remove_child(this._trashIcon);
          this._extraIcons.add_child(this._trashIcon);
          this._needsLayout = true;
        }
      }
    }

    _snapToContainerEdge(container, child, edge = true) {
      child.x = container.width / 2 - child.width / 2;
      child.y = container.height / 2 - child.height / 2;
      if (edge) {
        if (this.isVertical()) {
          if (this._position == DockPosition.LEFT) {
            child.x = 0;
          } else {
            child.x = container.width - child.width;
          }
        } else {
          if (this._position == DockPosition.TOP) {
            child.y = 0;
          } else {
            child.y = container.height - child.height;
          }
        }
      }
    }

    relayout(force = false) {
      if (!force && !this._needsLayout && this._icons) {
        return true;
      }

      if (force) {
        this._preferred = null;
      }

      if (!this.dash || !Compat.getDashContainer(this.dash)) {
        this._needsLayout = true;
        return false;
      }
      Compat.setDashLayoutDirection(this.dash, this.extension.apps_icon_front);

      const locations = [
        DockPosition.BOTTOM,
        DockPosition.LEFT,
        DockPosition.RIGHT,
        DockPosition.TOP,
      ];
      this._position =
        locations[this.extension.dock_location] || DockPosition.BOTTOM;

      if (this._config) {
        if (this._config['position']) {
          this._position = this._config['position'];
        }
      }

      this._updateExtraIcons();

      let m = this.getMonitor();
      if (!m) {
        this._needsLayout = true;
        return false;
      }

      let scaleFactor = m.geometry_scale;
      let vertical = this.isVertical();
      this._scaleFactor = scaleFactor;

      this._icons = this._findIcons();

      //! add explanation
      let flags = {
        top: {
          edgeX: 0,
          edgeY: 0,
          offsetX: 0,
          offsetY: 0,
        },
        bottom: {
          edgeX: 0,
          edgeY: 1,
          offsetX: 0,
          offsetY: -1,
        },
        left: {
          edgeX: 0,
          edgeY: 0,
          offsetX: 0,
          offsetY: 0,
        },
        right: {
          edgeX: 1,
          edgeY: 0,
          offsetX: -1,
          offsetY: 0,
        },
      };
      let f = flags[this._position];

      let width = 1200;
      let height = 140;
      //! use dock size limit - add preferences
      let dock_size_limit = 1;
      let animation_spread = this.extension.animation_spread;
      // let animation_magnify = this.extension.animation_magnify;

      // deterministic: from the app model, not from Dash population timing
      let iconCount = this._layoutIconCount();

      let iconMargins = 0;
      let iconStyle = '';
      if (this.extension.icon_spacing > 0) {
        let margin = 8 * this.extension.icon_spacing;
        if (vertical) {
          iconStyle = `margin-top: ${margin}px; margin-bottom: ${margin}px;`;
        } else {
          iconStyle = `margin-left: ${margin}px; margin-right: ${margin}px;`;
        }
        iconMargins = margin * 2 * iconCount;
      }

      let iconSize = this._preferredIconSize();
      this._iconSize = iconSize;
      //! why not use icon_spacing? animation spread should only be when animated
      let iconSizeSpaced = iconSize + 2 + 8 * animation_spread;

      let projectedWidth =
        iconSize +
        // (this.animated ? iconSizeSpaced : 0) +
        iconSizeSpaced * (iconCount > 3 ? iconCount : 3);
      projectedWidth += iconMargins;

      let scaleDown = 1.0;
      let limit = vertical ? 0.96 : 0.98; // use dock_size_limit
      let maxWidth = (vertical ? m.height : m.width) * limit;
      if (projectedWidth * scaleFactor > maxWidth * 0.98) {
        scaleDown = (maxWidth - iconSize / 2) / (projectedWidth * scaleFactor);
      }

      iconSize *= scaleDown;
      iconSizeSpaced *= scaleDown;
      projectedWidth *= scaleDown;

      // make multiple of 2
      iconSize = Math.floor(iconSize / 2) * 2;
      iconSizeSpaced = Math.floor(iconSizeSpaced / 2) * 2;
      projectedWidth = Math.floor(projectedWidth / 2) * 2;

      this._projectedWidth = projectedWidth;
      this._margin = iconMargins;

      this._edge_distance =
        (this.extension.edge_distance || 0) * 20 * scaleFactor;

      if (this.extension.panel_mode) {
        this._edge_distance = 0;
      }

      let itemSize = Math.floor(iconSizeSpaced * scaleFactor);
      this._icons.forEach((icon) => {
        icon.width = itemSize;
        icon.height = itemSize;
        if (icon.style != iconStyle) {
          icon.style = iconStyle;
        }
      });

      // separators must not out-grow the items: Shell's is created at its
      // own iconSize (64px, never adjusted - see setupDashProxy), ours at 48px
      if (!vertical) {
        [...(this._separators ?? []), this._separator].forEach((sep) => {
          if (!sep) return;
          sep._d2daHeight ??= sep.height;
          let sepHeight = Math.min(itemSize, sep._d2daHeight);
          if (sep.height != sepHeight) {
            sep.height = sepHeight;
          }
        });
      }

      // The dash cross-axis size is ours, not the natural size of whatever
      // the Shell Dash holds at this moment (new items request 64px until
      // sized above). Keeps _snapToContainerEdge() stable.
      if (vertical) {
        this.dash.height = -1;
        this.dash.width = itemSize;
      } else {
        this.dash.width = -1;
        this.dash.height = itemSize;
      }

      //! check with multi-monitor and scaled displays
      this.x = m.x;
      this.y = m.y;
      this.width = m.width;
      this.height = m.height;

      // reorient and reposition the dash
      Compat.setDashOrientation(this.dash, vertical);
      if (this._extraIcons) {
        if ('orientation' in this._extraIcons) {
          this._extraIcons.orientation = vertical
            ? Clutter.Orientation.VERTICAL
            : Clutter.Orientation.HORIZONTAL;
        } else if ('vertical' in this._extraIcons) {
          this._extraIcons.vertical = Boolean(vertical);
        } else if (this._extraIcons.layout_manager) {
          this._extraIcons.layout_manager.orientation = vertical
            ? Clutter.Orientation.VERTICAL
            : Clutter.Orientation.HORIZONTAL;
        }
      }

      // hug the edge
      // if (vertical) {
      //   this.dash.x = this.width * f.edgeX + this.dash.width * f.offsetX;
      //   this.dash.y = this.height / 2 - this.dash.height / 2;
      // } else {
      //   this.dash.x = this.width / 2 - this.dash.width / 2;
      //   this.dash.y = this.height * f.edgeY + this.dash.height * f.offsetY;
      // }

      // computation derived from animation scale, bounce travel, and edge distance
      let magnify = this.extension.animation_magnify * 1.8;
      let bounceHeight = this.extension.animation_bounce_height ?? 0.75;
      let bounceTravel = (iconSize / 3) * ((0.25 + bounceHeight) * 1.5);
      let edgeDistance = (this.extension.edge_distance || 0) * 20;
      if (this.extension.panel_mode) {
        edgeDistance = 0;
      }

      // Footprint must provide enough cross-axis clearance for:
      // itemSize + magnification/rise expansion + bounce travel + edge distance + margin buffer
      let maxMagnifyRise = iconSize * (1.2 * (1 + magnify));
      let fp = iconSize + maxMagnifyRise + bounceTravel + edgeDistance + 16;
      let maxFp = (vertical ? m.width : m.height) * 0.9;
      fp = Math.min(fp, maxFp / scaleFactor);

      if (vertical) {
        this.width = Math.round(fp * scaleFactor);
      } else {
        this.height = Math.round(fp * scaleFactor);
      }

      this._snapToContainerEdge(m, this, true);
      this.x += m.x;
      this.y += m.y;

      this._snapToContainerEdge(this, this.dash, true);

      this.renderArea.x = 0;
      this.renderArea.y = 0;
      this.renderArea.width = this.width;
      this.renderArea.height = this.height;

      this._iconSizeScaledDown = iconSize;
      this._scaledDown = scaleDown;

      // dwell
      //! add scaleFactor?
      let dwellHeight = 2;
      if (vertical) {
        this.dwell.width = dwellHeight;
        this.dwell.height = this.height;
        this.dwell.x = m.x;
        this.dwell.y = this.y;
        if (this._position == DockPosition.RIGHT) {
          this.dwell.x = m.x + m.width - dwellHeight;
        }
      } else {
        this.dwell.width = this.width;
        this.dwell.height = dwellHeight;
        this.dwell.x = this.x;
        this.dwell.y = this.y + this.height - this.dwell.height;
        if (this._position == DockPosition.TOP) {
          this.dwell.y = this.y;
        }
      }

      this._needsLayout = false;
      if (!this._fast_forward || this._fast_forward <= 0) {
        this._fast_forward = 20;
      }
      return true;
    }

    layout() {
      return this.relayout(true);
    }

    queueRelayout() {
      this._needsLayout = true;
    }

    _updateTransparenies() {
      let transparent =
        (Main.overview.visible || this.extension._inOverview) &&
        this.extension.overview_transparent_background;

      this._background.opacity = transparent ? 0 : 255;

      if (this.animator._bms && this.animator._bms.first_child) {
        this.animator._bms.first_child.visible =
          !transparent && this.extension.blur_background;
      }

      if (this.extension.customize_topbar) {
        let transparent_topbar =
          (Main.overview.visible || this.extension._inOverview) &&
          this.extension.overview_transparent_topbar_background;

        if (
          transparent_topbar &&
          (Main.panel.style == '' || Main.panel.style == null)
        ) {
          Main.panel.style = 'border: 0px; background: transparent;';
        } else if (!(Main.panel.style == '' || Main.panel.style == null)) {
          Main.panel.style = '';
        }
      }
    }

    preview() {
      this._preview = PREVIEW_FRAMES;
      this.animator._computed = null;
    }

    animate(dt = 15) {
      // the icons have no positions yet, see _fillDashHidden()
      if (this._showDashId || !this.dash?.has_allocation()) {
        return;
      }

      if (this._preview) {
        let p = null;

        if (this._icons && this._icons.length) {
          let icon = this._icons[this._icons.length >> 1];
          p = icon._icon.get_transformed_position();
          let s = icon._icon.get_transformed_size();
          p[0] += s[0] / 2;
          p[1] += s[1] / 2;
        }

        if (!p) {
          p = this.dash.get_transformed_position();
          p[0] += this.dash.width / 2;
          p[1] += this.dash.height / 2;
        }

        this.simulated_pointer = p;
        this._preview--;
      }

      //! add layout here instead of at the
      this.animator.animate(dt);

      // hack to mitigate jerkiness when a new icon is inserted
      if (!this._pauseBounce || this._pauseBounce <= 0) {
        while (this._fast_forward && this._fast_forward-- > 0) {
          this.animate(dt);
          this.dash.opacity = 0;
        }
      }
      this.simulated_pointer = null;

      if (this._pauseBounce && this._pauseBounce > 0) {
        this._pauseBounce -= dt;
      }
    }

    //! move these generic functions outside of this class
    _isWithinDash(p) {
      if (this._hidden || !this.struts) {
        return false;
      }
      let xy = this.struts.get_transformed_position();
      let wh = [this.struts.width, this.struts.height];
      if (isInRect([xy[0], xy[1], wh[0], wh[1]], p, 20)) {
        return true;
      }
      return false;
    }

    _beginAnimation(caller) {
      if (this.extension.debug_visual) {
        this.add_style_class_name('hi');
        this.struts?.add_style_class_name('hi');
        this.dwell?.add_style_class_name('hi');
      }

      this._favorite_ids = Compat.getFavoriteAppIds(Fav.getAppFavorites());
      if (!this._icons) {
        this._icons = this._findIcons();
        this._needsLayout = true;
      }

      this._snapToContainerEdge(this, this.dash, true);

      // if (caller) {
      //   console.log(`animation triggered by ${caller}`);
      // }
      if (this.extension._hiTimer && this.debounceEndSeq) {
        this.extension._loTimer.runDebounced(this.debounceEndSeq);
        // this.extension._loTimer.cancel(this.debounceEndSeq);
      }

      this.animationInterval = this.extension.animationInterval;
      if (this.extension._hiTimer) {
        if (!this._animationSeq) {
          this._animationSeq = this.extension._hiTimer.runLoop(
            (s) => {
              this.animate(s._delay);
            },
            this.animationInterval,
            'animationTimer'
          );
        } else {
          this.extension._hiTimer.runLoop(this._animationSeq);
        }
      }
    }

    _endAnimation() {
      if (this.extension.debug_visual) {
        this.remove_style_class_name('hi');
        this.struts?.remove_style_class_name('hi');
        this.dwell?.remove_style_class_name('hi');
      }

      this._updateFocusedIcon();

      if (this.extension._hiTimer) {
        this.extension._hiTimer.cancel(this._animationSeq);
        this.extension._loTimer.cancel(this.debounceEndSeq);
      }
      this.autohider._debounceCheckHide();
      // this._icons = null;
      this._dragged = null;
      this._lastHoveredIcon = null;
    }

    _destroyList() {
      // null first: DockItemList._animate calls this mid-frame and its
      // remaining passes bail out on a null dock._list
      let list = this._list;
      this._list = null;
      list?.destroy();
    }

    _debounceEndAnimation() {
      if (this.extension._loTimer) {
        if (!this.debounceEndSeq) {
          this.debounceEndSeq = this.extension._loTimer.runDebounced(
            () => {
              this._endAnimation();
            },
            ANIM_DEBOUNCE_END_DELAY + this.animationInterval,
            'debounceEndAnimation'
          );
        } else {
          this.extension._loTimer.runDebounced(this.debounceEndSeq);
        }
      }
    }

    cancelAnimations() {
      this.extension._hiTimer.cancel(this._animationSeq);
      this._animationSeq = null;
      this.extension._hiTimer.cancel(this.autohider._animationSeq);
      this.autohider._animationSeq = null;
    }

    _updateFocusedIcon() {
      // apply focus
      this._icons?.forEach((icon) => {
        if (!icon._renderer) return;
        if (icon._appwell?.app) {
          let app = icon._appwell?.app;
          if (!app.get_windows) return;
          let windows = this.getAppWindowsFiltered(app);
          windows.forEach((w) => {
            if (w.has_focus()) {
              icon._renderer.set_style_class_name('icon-focused');
              // icon._renderer.style = 'background-color: rgba(255,0,0,0.2); border-radius: 8px;'
            }
          });
        }
      });
    }

    _maybeMinimizeOrMaximize(app, button) {
      if (!app?.get_windows) {
        return;
      }

      // let windows = app.get_windows();
      let windows = this.getAppWindowsFiltered(app);
      if (!windows.length) {
        return;
      }

      let event = Clutter.get_current_event();
      let modifiers = event ? event.get_state() : 0;
      // St.Button activates on release, whose state still holds the pressed
      // button mask; prefer the button Shell passes to activate()
      let eventButton = null;
      if (event) {
        let type = event.type();
        if (
          type == Clutter.EventType.BUTTON_PRESS ||
          type == Clutter.EventType.BUTTON_RELEASE
        ) {
          eventButton = event.get_button();
        }
      }
      let shift = (modifiers & Clutter.ModifierType.SHIFT_MASK) != 0;
      let isMiddleButton =
        (button ?? eventButton) == Clutter.BUTTON_MIDDLE ||
        (modifiers & Clutter.ModifierType.BUTTON2_MASK) != 0;
      let isCtrlPressed = (modifiers & Clutter.ModifierType.CONTROL_MASK) != 0;
      let openNewWindow =
        app.can_open_new_window() &&
        app.state == Shell.AppState.RUNNING &&
        (isCtrlPressed || isMiddleButton);
      if (openNewWindow) return;

      let workspaceManager = global.workspace_manager;
      let activeWs = workspaceManager.get_active_workspace();
      let focusedWindow = null;

      windows.forEach((w) => {
        if (w.has_focus()) {
          focusedWindow = w;
        }
      });

      // delay - allow dash to actually call 'activate' first
      if (focusedWindow) {
        this.extension._hiTimer.runOnce(() => {
          if (shift) {
            if (
              (focusedWindow.is_maximized && focusedWindow.is_maximized()) ||
              (focusedWindow.get_maximized &&
                focusedWindow.get_maximized() == 3)
            ) {
              Compat.unmaximizeWindow(focusedWindow);
            } else {
              Compat.maximizeWindow(focusedWindow);
            }
          } else {
            windows.forEach((w) => {
              w.minimize();
            });
          }
        }, 50);
      } else {
        const hidden = windows.filter((w) => {
          return w.is_hidden();
        });

        // multi-monitors fix -- where focus can seem to get lost
        if (!hidden.length) {
          let windows = app.get_windows().filter((w) => {
            return w.get_monitor() == this._monitor.index;
          });
          if (windows.length > 0) {
            this.extension._hiTimer.runOnce(() => {
              this._raiseAndFocus(windows[0]);
            }, 50);
          }
          return;
        }

        this.extension._hiTimer.runOnce(() => {
          windows.forEach((w) => {
            if (w.is_hidden()) {
              w.unminimize();
              if (w.has_focus()) {
                w.raise();
              }
            }
          });
        }, 50);
      }
    }

    _pauseAllBounce(t = 250) {
      this._pauseBounce = t;
    }

    _maybeBounce(container, just_do_it) {
      if (this._pauseBounce && this._pauseBounce > 0) {
        return;
      }
      if (!this.extension.open_app_animation) {
        return;
      }
      if (
        !container.child.app ||
        (container.child.app &&
          container.child.app.get_n_windows &&
          !container.child.app.get_n_windows())
      ) {
        if (container.child) {
          this.animator.bounceIcon(container.child);
          return;
        }
      }
      // bounce the custom icons
      if (container.custom_icon || just_do_it) {
        this.animator.bounceIcon(container.child);
      }
    }

    getAppWindowsFiltered(app) {
      var apply_filtering = this.extension.multi_monitor_filter != 0;

      // no filtering needed for a single dock
      if (apply_filtering && this.extension.multi_monitor_preference == 0) {
        apply_filtering = false;
      }

      // no filtering needed on single monitor desktop
      if (apply_filtering && Main.layoutManager.monitors.length == 1) {
        apply_filtering = false;
      }

      // apply filtering only if app appears on multiple monitors
      // 2 - whenever applicable
      if (apply_filtering && this.extension.multi_monitor_filter == 2) {
        var on_current_monitor = false;
        var on_other_monitor = false;

        app.get_windows().forEach((w) => {
          on_current_monitor =
            on_current_monitor || w.get_monitor() == this._monitor.index;
          on_other_monitor =
            on_other_monitor || w.get_monitor() != this._monitor.index;
        });

        if (!(on_current_monitor && on_other_monitor)) {
          apply_filtering = false;
        }
      }

      if (apply_filtering) {
        return app.get_windows().filter((w) => {
          return w.get_monitor() == this._monitor.index;
        });
      }
      return app.get_windows();
    }

    _onScrollEvent(obj, evt) {
      this._lastScrollEvent = evt;
      let pointer = global.get_pointer();
      let target = this._nearestIcon; // this._hoveredIcon;
      // console.log(`${target == this._hoveredIcon}`);
      if (target) {
        if (this._scrollCounter < -2 || this._scrollCounter > 2)
          this._scrollCounter = 0;

        let icon = target;

        // adjustment for touch scroll (much more sensitive) and mouse scrollwheel
        let multiplier = 1;
        if (
          evt.get_source_device().get_device_type() == 5 ||
          evt.get_source_device().get_device_name().includes('Touch')
        ) {
          multiplier = 1;
        } else {
          multiplier = 5;
        }

        let SCROLL_RESOLUTION =
          MIN_SCROLL_RESOLUTION +
          MAX_SCROLL_RESOLUTION -
          (MAX_SCROLL_RESOLUTION * this.extension.scroll_sensitivity || 0);

        if (icon._appwell && icon._appwell.app) {
          this._lastScrollObject = icon;
          let direction = evt.get_scroll_direction();
          switch (direction) {
            case Clutter.ScrollDirection.UP:
            case Clutter.ScrollDirection.LEFT:
              this._scrollCounter += (1 / SCROLL_RESOLUTION) * multiplier;
              break;
            case Clutter.ScrollDirection.DOWN:
            case Clutter.ScrollDirection.RIGHT:
              this._scrollCounter -= (1 / SCROLL_RESOLUTION) * multiplier;
              break;
          }
          this._cycleWindows(icon._appwell.app, evt);
        }
      }
    }

    // an overly sensitive setting will make window cycle too fast. allow a half second pause after each cycle
    _lockCycle() {
      if (this._lockedCycle) return;
      this._lockedCycle = true;
      this.extension._hiTimer.runOnce(() => {
        this._lockedCycle = false;
      }, 150);
    }

    _raiseAndFocus(w) {
      let workspaceManager = global.workspace_manager;
      let activeWs = workspaceManager.get_active_workspace();
      if (activeWs == w.get_workspace()) {
        w.raise();
        w.focus(0);
      } else {
        activeWs.activate_with_focus(w, global.get_current_time());
      }
    }

    _cycleWindows(app, evt) {
      if (this._lockedCycle) {
        this._scrollCounter = 0;
        return false;
      }

      let focusId = 0;
      let workspaceManager = global.workspace_manager;
      let activeWs = workspaceManager.get_active_workspace();

      // let windows = app.get_windows();
      let windows = this.getAppWindowsFiltered(app);

      if (evt.get_state() & Clutter.ModifierType.CONTROL_MASK) {
        windows = windows.filter((w) => {
          return activeWs == w.get_workspace();
        });
      }

      let nw = windows.length;
      windows.sort((w1, w2) => {
        return w1.get_id() > w2.get_id() ? -1 : 1;
      });

      //! add explanations
      if (nw > 1) {
        for (let i = 0; i < nw; i++) {
          if (windows[i].has_focus()) {
            focusId = i;
          }
          if (windows[i].is_hidden()) {
            windows[i].unminimize();
            windows[i].raise();
          }
        }

        let current_focus = focusId;

        if (this._scrollCounter < -1 || this._scrollCounter > 1) {
          focusId += Math.round(this._scrollCounter);
          if (focusId < 0) {
            focusId = nw - 1;
          }
          if (focusId >= nw) {
            focusId = 0;
          }
          this._scrollCounter = 0;
        }

        if (current_focus == focusId) return;
      } else if (nw == 1) {
        if (windows[0].is_hidden()) {
          windows[0].unminimize();
          windows[0].raise();
        }
      }

      let window = windows[focusId];
      if (window) {
        this._lockCycle();
        this._raiseAndFocus(window);
      }
    }
  }
);
