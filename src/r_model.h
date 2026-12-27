// SPDX-License-Identifier: GPL-2.0-or-later
//
// 3D models in place of sprites, for both renderers: which thing is drawn with which model, and its vertices in the map.
// doco/browser/10-models.md describes what a user can put in.
//
// The renderers only ask: R_Model_Find (does this thing have a model now, and how large is it), then R_Model_Pose (its triangles).
// Nothing here writes to a thing or a level.

#ifndef R_MODEL_H
#define R_MODEL_H

#include "doomtype.h"
#include "command.h"
#include "p_mobj.h"
#include "r_defs.h"

extern consvar_t  cv_models;

// Map units to fixed_t; what R_Model_Find gives is below 8192.
#define MODEL_FIXED(f)  ((fixed_t)((f) * 65536.0f))

// A texture of a model.  Its sides are powers of 2.
typedef struct model_skin_s {
    int       width, height;
    byte *    rgba;             // red, green, blue, alpha
    byte *    pal;              // the nearest colours of the palette
    boolean   has_holes;        // some pixels are not drawn (alpha below 128)
    void *    hw;               // the hardware renderer's textures of it (hw_model.c)
    struct model_skin_s * next;
    char      name[128];
} model_skin_t;

typedef struct {
    float     x, y, z;          // in the map
    float     s, t;             // over the skin
    float     shade;            // 0 .. 1, times the light of the thing
} model_vertex_t;

typedef struct {
    const model_skin_t *    skin;
    const model_vertex_t *  verts;
    const uint32_t *        tris;       // three a triangle
    uint32_t                num_verts, num_tris;
} model_mesh_t;

typedef struct {
    const struct model_def_s *    def;
    const struct model_entry_s *  entry, * next;    // this frame, and the one it goes to
    float     lerp;                     // how far to it
    float     radius, zmin, zmax;       // around the thing's position
} model_pose_t;

// Called before a view is drawn.  Reads the definitions, when they were not read or another wad was added.
void     R_Model_Setup( void );
boolean  R_Model_Find( const mobj_t * mo, /*OUT*/ model_pose_t * pose );
// Returns the number of meshes.  They are there until the next call.
int      R_Model_Pose( const mobj_t * mo, const model_pose_t * pose, /*OUT*/ const model_mesh_t ** meshes );

// The software renderer (r_modelsw.c).
// A thing is drawn once a view, into a picture of its own; R_DrawVisSprite then takes from it the parts that are to be seen.
void     R_ModelSW_Clear( void );       // a new view
boolean  R_ModelSW_Project( mobj_t * mo, fixed_t tz, /*OUT*/ int * x1, int * x2, fixed_t * gz_top, fixed_t * gz_bot, int * picture );
void     R_ModelSW_Draw( int picture, int x1, int x2 );

#ifdef HWRENDER
// hw_model.c
void     HWR_Model_FreeSkins( model_skin_t * list );    // the skins are about to go
#endif

#endif
