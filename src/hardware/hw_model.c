// SPDX-License-Identifier: GPL-2.0-or-later
//
// 3D models in the hardware renderers.  Which model, and its triangles in the map, are r_model.c's; here are its textures, and the
// calls to the driver.

#include <stdlib.h>

#include "../doomincl.h"

#ifdef HWRENDER
#include "hw_glob.h"
#include "hw_drv.h"
#include "hw_model.h"
#include "../r_data.h"
#include "../r_state.h"
#include "../v_video.h"

// A skin as the driver takes it: true colours with the game's gamma; one for each player colour that it was seen with.
typedef struct hw_skin_s {
    struct hw_skin_s *  next;
    const byte *        colormap;
    unsigned int        made;       // palette_num when the colours were set
    Mipmap_t            mip;
} hw_skin_t;

static unsigned int  palette_num = 1;

void  HWR_Model_PaletteChanged( void )
{
    palette_num++;      // the driver has dropped its textures
}

static void  use_skin( const model_skin_t * skin, const byte * colormap )
{
    hw_skin_t ** list = (hw_skin_t **) & ((model_skin_t *) skin)->hw, * hs;
    if( colormap == & reg_colormaps[0] )  colormap = NULL;
    for( hs=*list; hs && hs->colormap != colormap; hs=hs->next ) ;
    if( ! hs )
    {
        hs = calloc( 1, sizeof(*hs) );
        if( ! hs )  return;
        hs->mip.GR_data = malloc( (size_t) skin->width * skin->height * sizeof(RGBA_t) );
        if( ! hs->mip.GR_data )  { free( hs );  return; }
        hs->mip.GR_format = GR_RGBA;
        hs->mip.width = skin->width;
        hs->mip.height = skin->height;
        hs->mip.tfflags = TF_WRAPXY | ( skin->has_holes ? TF_TRANSPARENT : 0 );
        hs->colormap = colormap;
        hs->next = *list;
        *list = hs;
    }
    if( hs->made != palette_num )
    {
        RGBA_t *  o = (RGBA_t *) hs->mip.GR_data;
        int  i, n = skin->width * skin->height;
        for( i=0; i<n; i++, o++ )
        {
            const byte *  c = skin->rgba + i*4;
            int  p = skin->pal[i];
            if( colormap && colormap[p] != p )
                *o = V_GetColor( colormap[p] );
            else
            {
                o->s.red = V_Gamma( c[0] );
                o->s.green = V_Gamma( c[1] );
                o->s.blue = V_Gamma( c[2] );
            }
            o->s.alpha = c[3];
        }
        hs->made = palette_num;
    }
    HWD.pfnSetTexture( & hs->mip );
}

void  HWR_Model_FreeSkins( model_skin_t * list )
{
    boolean  any = false;
    model_skin_t *  sk;
    for( sk=list; sk; sk=sk->next )  if( sk->hw )  any = true;
    if( ! any )  return;
    // The driver has a list of the textures that it holds.
    if( HWD.pfnClearMipMapCache )  HWD.pfnClearMipMapCache();
    for( sk=list; sk; sk=sk->next )
        while( sk->hw )
        {
            hw_skin_t *  hs = sk->hw;
            sk->hw = hs->next;
            free( hs->mip.GR_data );
            free( hs );
        }
}

void  HWR_DrawModel( const mobj_t * mo, const model_pose_t * pose, FSurfaceInfo_t * surf, FBITFIELD blend, const byte * colormap )
{
    const model_mesh_t *  meshes;
    int      i, num, pass;
    boolean  opaque = ( surf->FlatColor.s.alpha == 0xFF ) && ( blend & PF_Occlude );

    if( ! HWD.pfnDrawModel )  return;
    num = R_Model_Pose( mo, pose, & meshes );
    // One that is seen through: only its nearest surface, not its inside and far side.  So its depth first, without colour.
    for( pass = opaque ? 1 : 0; pass<2; pass++ )
        for( i=0; i<num; i++ )
        {
            FSurfaceInfo_t  s = *surf;
            FBITFIELD       flags = blend | PF_Modulated | PF_Clip;
            if( pass == 0 )
            {
                s.FlatColor.s.alpha = 0xFF;
                flags = PF_InvisibleB | PF_Occlude | PF_Modulated | PF_Clip;
            }
            use_skin( meshes[i].skin, colormap );
            HWD.pfnDrawModel( & s, meshes[i].verts, meshes[i].num_verts, meshes[i].tris, meshes[i].num_tris * 3, flags );
        }
}
#endif
