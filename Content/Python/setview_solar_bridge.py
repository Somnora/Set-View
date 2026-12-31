# -*- coding: utf-8 -*-
"""
SetView's sun and sky in the level that is open in Unreal Engine 5
------------------------------------------------------------------
import_setview.py lights the level it builds for a scene. This script does that
part alone, in a level of your own: its DirectionalLight, SkyAtmosphere and
SkyLight take the place, the date, the hour and the weather of the scene's Solar
Studio (what the level lacks is added), and a volume fixes the exposure as
SetView's camera has it. Nothing else in the level changes.

Usage in Unreal Engine (import_setview.py lies beside it, in Content/Python):
    import setview_solar_bridge
    setview_solar_bridge.import_solar_from_json('/path/to/scene.setview.json')   # or a .setviewpkg

Usage via Command Line / Standalone Verification:
    python3 Content/Python/setview_solar_bridge.py --scene /path/to/scene.setview.json
    python3 Content/Python/setview_solar_bridge.py --verify
"""

import argparse
import os
import sys
from typing import Any, Dict, Tuple

import import_setview as setview


def import_solar_from_json(scene_path: str) -> bool:
    """Says where the scene's sun stands and how bright it is; inside Unreal, lights the open level with it."""
    if not os.path.exists(scene_path):
        print(f"[SetView Solar] Error: file not found: {scene_path}")
        return False
    scene = setview.load_scene_file(scene_path)
    solar = scene.get('solar')
    if not isinstance(solar, dict) or solar.get('enabled') is False:
        print("[SetView Solar] The sun is switched off in this scene.")
        return False
    height, compass = setview.sun_position(solar)
    direct, sky = setview.daylight_lux(height, solar)
    print(f"[SetView Solar] {scene.get('name', 'The scene')}: the sun stands {height:.2f} degrees high at {compass:.2f} degrees of the compass, "
          f"{direct:.0f} lux on what faces it and {sky:.0f} lux from the sky.")
    return setview.light_open_level(scene) if setview.IN_UNREAL else True


def _solar(latitude: float, longitude: float, zone: float, date: Tuple[int, int, int], hour: float, **more: Any) -> Dict[str, Any]:
    year, month, day = date
    return {'enabled': True, 'outdoors': True, 'location': {'latitude': latitude, 'longitude': longitude, 'timezoneOffsetHours': zone},
            'date': {'year': year, 'month': month, 'day': day}, 'timeOfDayHours': hour, **more}


def verify_solar_bridge() -> bool:
    """The sun stands where it does, its light grows through a morning, and Unreal's lamp shines away from it."""
    los_angeles, london, sydney = (34.0928, -118.3287, -8), (51.5489, -0.5342, 0), (-33.8915, 151.2227, 10)

    def height(place: Tuple[float, float, float], date: Tuple[int, int, int], hour: float) -> float:
        return setview.sun_position(_solar(*place, date, hour))[0]

    top = max(height(los_angeles, (2026, 6, 21), 11.5 + m / 60) for m in range(60))
    assert abs(top - (90 - 34.0928 + 23.44)) < 0.02, f"the summer solstice's sun stands over the tropic: {top}"
    assert abs(height(london, (2026, 12, 21), 15.9) + 0.27) < 0.1, "west of London, winter solstice: the sun sets at 15:54"
    assert 70 <= height(sydney, (2026, 12, 21), 12.0) <= 85, "Sydney in December: a high sun"
    assert height(los_angeles, (2026, 6, 21), 0.5) < -18, "deep night"

    # 20:00 on December 31 in Los Angeles is 04:00 on January 1 in Greenwich: the same sun either way.
    here = setview.sun_position(_solar(*los_angeles, (2026, 12, 31), 20.0))
    there = setview.sun_position(_solar(34.0928, -118.3287, 0, (2027, 1, 1), 4.0))
    assert max(abs(a - b) for a, b in zip(here, there)) < 1e-6, (here, there)

    # From dawn on the light only grows: it does not go dark again as the sun comes up.
    morning = [_solar(*los_angeles, (2026, 6, 21), 4.0 + m / 60) for m in range(7 * 60)]
    light = [setview.daylight_lux(setview.sun_position(solar)[0], solar) for solar in morning]
    assert all(a <= b + 1e-9 for before, after in zip(light, light[1:]) for a, b in zip(before, after)), "the light falls in the morning"

    # At noon the sun stands in the south, SetView's +Z and Unreal's -X: its light goes to +X, and down.
    sun = setview.surroundings({'solar': _solar(*los_angeles, (2026, 6, 21), 11.9)})['things'][0]
    x, y, z = setview.ue_rotation_axes(sun['rot'])[0]
    assert sun['label'] == 'SetView Sun' and x > 0.15 and abs(y) < 0.05 and z < -0.9, (sun['rot'], x, y, z)
    print("[SetView Solar] Verification passed: the sun's height, its light and its direction in Unreal.")
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description="SetView's sun and sky for Unreal Engine 5")
    parser.add_argument('--verify', action='store_true', help="check the sun's height, light and direction")
    parser.add_argument('--scene', type=str, help="path of a .setview.json or .setviewpkg")
    args = parser.parse_args()
    if args.scene:
        sys.exit(0 if import_solar_from_json(args.scene) else 1)
    verify_solar_bridge()
