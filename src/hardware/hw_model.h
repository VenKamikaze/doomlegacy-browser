// SPDX-License-Identifier: GPL-2.0-or-later
//
// 3D models in the hardware renderers: hw_model.c.

#ifndef HW_MODEL_H
#define HW_MODEL_H

#include "hw_data.h"
#include "hw_defs.h"
#include "../r_model.h"

// surf : the light of the thing; blend : PF_ flags, as for its sprite; colormap : the player's colours, or & reg_colormaps[0]
// The transform of the map must be in use.
void  HWR_DrawModel( const mobj_t * mo, const model_pose_t * pose, FSurfaceInfo_t * surf, FBITFIELD blend, const byte * colormap );

// The palette, or the gamma in it, has changed.
void  HWR_Model_PaletteChanged( void );

#endif
