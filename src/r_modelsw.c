// SPDX-License-Identifier: GPL-2.0-or-later
//
// 3D models in the software renderer.
//
// A model is a sprite whose picture is made for the view: R_ProjectSprite asks for its place on the screen, and everything the
// renderer does with a sprite stays as it is (order, 3D floors that cut it, walls and planes that hide columns of it).
// When the first part of it is drawn, its triangles are drawn into a picture of its own, with a depth buffer of its own; each part
// is then taken from that picture by columns, through the column drawers of sprites.  So every colour depth, light, fog, translucency
// and player colour works as it does for a sprite.

#include <stdlib.h>
#include <string.h>
#include <math.h>

#include "doomincl.h"
#include "doomstat.h"
#include "r_local.h"
#include "r_state.h"
#include "r_light32.h"
#include "r_hiressw.h"
#include "r_things.h"
#include "r_model.h"
#include "screen.h"

#define NEAR_Z   4.0f       // MINZ of r_things.c
#define SHADES   32         // rows of the colormap from full light to dark

typedef struct {
    mobj_t *      mo;
    model_pose_t  pose;
    int           x0, y0, w, h;     // on the screen
    byte *        pix;              // [w * h] by column; NULL until it is drawn
    byte *        cover;            // [w * h] 1: there is a pixel
    uint32_t *    rgb;              // [w * h] in full colour, in the memory of pix; or NULL
} model_pic_t;

static model_pic_t *  pictures;
static int          num_pictures, max_pictures;
static float *      depth;          // 1/z, of the picture being made
static size_t       max_depth;

void  R_ModelSW_Clear( void )
{
    int  i;
    for( i=0; i<num_pictures; i++ )  free( pictures[i].pix );
    num_pictures = 0;
}

boolean  R_ModelSW_Project( mobj_t * mo, fixed_t tz_fixed, int * x1, int * x2, fixed_t * gz_top, fixed_t * gz_bot, int * picture )
{
    model_pose_t  pose;
    model_pic_t *   pic;
    float  tz = FIXED_TO_FLOAT( tz_fixed ), tx, dx, dy, near_z, far_z, cx = FIXED_TO_FLOAT( centerxfrac );
    float  px = FIXED_TO_FLOAT( projection_x ), left, right, lo, hi;

    if( ! R_Model_Find( mo, & pose ) )  return false;

    // The columns that a cylinder around the thing can cover.
    dx = FIXED_TO_FLOAT( mo->x - viewx );
    dy = FIXED_TO_FLOAT( mo->y - viewy );
    tx = dx * FIXED_TO_FLOAT( viewsin ) - dy * FIXED_TO_FLOAT( viewcos );
    near_z = tz - pose.radius;
    if( near_z < NEAR_Z )  near_z = NEAR_Z;
    far_z = tz + pose.radius;
    left = tx - pose.radius;
    right = tx + pose.radius;
    lo = cx + left * px / ( left < 0 ? near_z : far_z );
    hi = cx + right * px / ( right > 0 ? near_z : far_z );
    // out of the view: as x1 and x2 of a sprite that is
    *x1 = ( lo < -30000 ) ? -30000 : ( lo > 30000 ) ? 30000 : (int) floorf( lo );
    *x2 = ( hi < -30000 ) ? -30000 : ( hi > 30000 ) ? 30000 : (int) ceilf( hi );
    *gz_top = mo->z + MODEL_FIXED( pose.zmax );
    *gz_bot = mo->z + MODEL_FIXED( pose.zmin );
    *picture = -1;
    if( *x1 >= rdraw_viewwidth || *x2 < 0 )  return true;

    if( num_pictures >= max_pictures )
    {
        int  n = max_pictures ? max_pictures * 2 : 64;
        model_pic_t * p = realloc( pictures, n * sizeof(*p) );
        if( ! p )  return false;
        pictures = p;
        max_pictures = n;
    }
    pic = & pictures[ num_pictures ];
    memset( pic, 0, sizeof(*pic) );
    pic->mo = mo;
    pic->pose = pose;
    pic->x0 = ( *x1 < 0 ) ? 0 : *x1;
    pic->w = ( ( *x2 >= rdraw_viewwidth ) ? rdraw_viewwidth - 1 : *x2 ) - pic->x0 + 1;
    *picture = num_pictures++;
    return true;
}


// ---- Triangles ---------------------------------------------------------------------------------------------------

typedef struct {
    float  x, y;                // on the screen
    float  iz, sz, tz, hz;      // 1/z; the skin's coordinates in pixels, and the shade, times it
} corner_t;

static const model_skin_t *  tri_skin;

static void  draw_triangle( model_pic_t * pic, const corner_t * a, const corner_t * b, const corner_t * c )
{
    const corner_t * t;
    float  dx1, dy1, dx2, dy2, det, xlo, xhi;
    float  diz_x, diz_y, dsz_x, dsz_y, dtz_x, dtz_y, dhz_x, dhz_y;
    int    x, xend, y, yend, smask = tri_skin->width - 1, tmask = tri_skin->height - 1, sbits = 0;

    // by x
    if( b->x < a->x )  { t = a;  a = b;  b = t; }
    if( c->x < b->x )  { t = b;  b = c;  c = t; }
    if( b->x < a->x )  { t = a;  a = b;  b = t; }
    xlo = ceilf( a->x - 0.5f );
    xhi = ceilf( c->x - 0.5f ) - 1;
    if( xlo < pic->x0 )  xlo = pic->x0;
    if( xhi > pic->x0 + pic->w - 1 )  xhi = pic->x0 + pic->w - 1;
    if( xlo > xhi )  return;

    dx1 = b->x - a->x;  dy1 = b->y - a->y;  dx2 = c->x - a->x;  dy2 = c->y - a->y;
    det = dx1 * dy2 - dx2 * dy1;
    if( fabsf( det ) < 1e-6f )  return;
    det = 1 / det;
#define GRADIENT(f, gx, gy)  { float d1 = b->f - a->f, d2 = c->f - a->f;  gx = (d1*dy2 - d2*dy1) * det;  gy = (d2*dx1 - d1*dx2) * det; }
    GRADIENT( iz, diz_x, diz_y )
    GRADIENT( sz, dsz_x, dsz_y )
    GRADIENT( tz, dtz_x, dtz_y )
    GRADIENT( hz, dhz_x, dhz_y )
#undef GRADIENT
    while( (1 << sbits) < tri_skin->width )  sbits++;

    for( x=xlo, xend=xhi; x<=xend; x++ )
    {
        float  xc = x + 0.5f, y1, y2, iz, sz, tz, hz, ox, oy;
        size_t  o;
        byte *  pix, * cover;
        float * dep;
        y1 = a->y + dy2 / dx2 * (xc - a->x);
        if( xc < b->x )  y2 = a->y + dy1 / dx1 * (xc - a->x);
        else  y2 = ( c->x > b->x ) ? b->y + (c->y - b->y) / (c->x - b->x) * (xc - b->x) : b->y;
        if( y1 > y2 )  { float q = y1;  y1 = y2;  y2 = q; }
        y1 = ceilf( y1 - 0.5f );
        y2 = ceilf( y2 - 0.5f ) - 1;
        if( y1 < pic->y0 )  y1 = pic->y0;
        if( y2 > pic->y0 + pic->h - 1 )  y2 = pic->y0 + pic->h - 1;
        if( ! ( y1 <= y2 ) )  continue;
        y = y1;
        yend = y2;
        ox = xc - a->x;
        oy = y + 0.5f - a->y;
        iz = a->iz + diz_x * ox + diz_y * oy;
        sz = a->sz + dsz_x * ox + dsz_y * oy;
        tz = a->tz + dtz_x * ox + dtz_y * oy;
        hz = a->hz + dhz_x * ox + dhz_y * oy;
        o = (size_t)( x - pic->x0 ) * pic->h + ( y - pic->y0 );
        pix = pic->pix + o;
        cover = pic->cover + o;
        dep = depth + o;
        for( ; y<=yend; y++, pix++, cover++, dep++, iz+=diz_y, sz+=dsz_y, tz+=dtz_y, hz+=dhz_y )
        {
            float  z, sh;
            int    tex, row;
            if( iz <= *dep )  continue;
            z = 1 / iz;
            tex = ( ( (int) floorf( tz * z ) & tmask ) << sbits ) | ( (int) floorf( sz * z ) & smask );
            if( tri_skin->has_holes && tri_skin->rgba[tex*4+3] < 128 )  continue;
            sh = 1 - hz * z;
            row = ( sh > 0 ) ? (int)( sh * SHADES + 0.5f ) : 0;
            if( row > SHADES-1 )  row = SHADES-1;
            *dep = iz;
            *pix = reg_colormaps[ row * 256 + tri_skin->pal[tex] ];
            *cover = 1;
            if( pic->rgb )
            {
                // the skin's own colour: a row is 1/32 of the light
                const byte *  p = & tri_skin->rgba[ tex*4 ];
                int  k = ( sh > 0 ) ? 256 - (int)( sh * (SHADES * 256/32) ) : 256;
                if( k < 256 - SHADES * 256/32 )  k = 256 - SHADES * 256/32;
                pic->rgb[ pix - pic->pix ] = 0xFF000000u | ( p[0]*k >> 8 ) << 16 | ( p[1]*k >> 8 ) << 8 | ( p[2]*k >> 8 );
            }
        }
    }
}

// A vertex as seen: x to the right, y up, z away
typedef struct { float x, y, z, s, t, shade; }  eye_t;

static float  proj_x, proj_y, centre_x, centre_y;

static void  to_screen( const eye_t * e, corner_t * c )
{
    c->iz = 1 / e->z;
    c->x = centre_x + e->x * proj_x * c->iz;
    c->y = centre_y - e->y * proj_y * c->iz;
    c->sz = e->s * tri_skin->width * c->iz;
    c->tz = e->t * tri_skin->height * c->iz;
    c->hz = e->shade * c->iz;
}

static void  clip_and_draw( model_pic_t * pic, const eye_t * v0, const eye_t * v1, const eye_t * v2 )
{
    const eye_t * in[3] = { v0, v1, v2 };
    corner_t  c[4];
    int  i, n = 0;
    for( i=0; i<3; i++ )
    {
        const eye_t * a = in[i], * b = in[(i+1)%3];
        if( a->z >= NEAR_Z )  to_screen( a, & c[n++] );
        if( ( a->z >= NEAR_Z ) != ( b->z >= NEAR_Z ) )
        {
            float  f = (NEAR_Z - a->z) / (b->z - a->z);
            eye_t  m;
            m.x = a->x + (b->x - a->x)*f;  m.y = a->y + (b->y - a->y)*f;  m.z = NEAR_Z;
            m.s = a->s + (b->s - a->s)*f;  m.t = a->t + (b->t - a->t)*f;  m.shade = a->shade + (b->shade - a->shade)*f;
            to_screen( & m, & c[n++] );
        }
    }
    for( i=2; i<n; i++ )  draw_triangle( pic, & c[0], & c[i-1], & c[i] );
}

static void  make_picture( model_pic_t * pic )
{
    static eye_t *   eyes;
    static uint32_t  max_eyes;
    const model_mesh_t *  meshes;
    int     num = R_Model_Pose( pic->mo, & pic->pose, & meshes ), i;
    float   vx = FIXED_TO_FLOAT( viewx ), vy = FIXED_TO_FLOAT( viewy ), vz = FIXED_TO_FLOAT( viewz );
    float   vc = FIXED_TO_FLOAT( viewcos ), vs = FIXED_TO_FLOAT( viewsin ), top = 1e9f, bot = -1e9f;
    size_t  size;
    uint32_t  total = 0, k, base;

    proj_x = FIXED_TO_FLOAT( projection_x );
    proj_y = FIXED_TO_FLOAT( projection_y );
    centre_x = FIXED_TO_FLOAT( centerxfrac );
    centre_y = FIXED_TO_FLOAT( centeryfrac );
    pic->h = 0;
    for( i=0; i<num; i++ )  total += meshes[i].num_verts;
    if( total > max_eyes )
    {
        free( eyes );
        max_eyes = total + total/2;
        eyes = malloc( max_eyes * sizeof(*eyes) );
        if( ! eyes )  { max_eyes = 0;  return; }
    }
    for( i=0, total=0; i<num; i++ )
        for( k=0; k<meshes[i].num_verts; k++, total++ )
        {
            const model_vertex_t * v = & meshes[i].verts[k];
            eye_t *  e = & eyes[total];
            float  dx = v->x - vx, dy = v->y - vy, y, z;
            e->x = dx * vs - dy * vc;
            e->y = v->z - vz;
            e->z = dx * vc + dy * vs;
            e->s = v->s;  e->t = v->t;  e->shade = v->shade;
            z = ( e->z < NEAR_Z ) ? NEAR_Z : e->z;      // cut there: not higher or lower than this
            y = centre_y - e->y * proj_y / z;
            if( y < top )  top = y;
            if( y > bot )  bot = y;
        }
    if( top < 0 )  top = 0;
    if( bot > rdraw_viewheight - 1 )  bot = rdraw_viewheight - 1;
    if( ! ( top <= bot ) )  return;
    pic->y0 = top;
    pic->h = (int) bot - pic->y0 + 1;

    size = (size_t) pic->w * pic->h;
    pic->pix = malloc( ( ( size * 2 + 3 ) & ~(size_t) 3 ) + ( R_Light32_Full() ? size * 4 : 0 ) );
    if( size > max_depth )
    {
        free( depth );
        depth = malloc( size * sizeof(float) );
        max_depth = depth ? size : 0;
    }
    if( ! pic->pix || ! depth )
    {
        free( pic->pix );
        pic->pix = NULL;
        pic->h = 0;
        return;
    }
    pic->rgb = R_Light32_Full() ? (uint32_t *)( pic->pix + ( ( size * 2 + 3 ) & ~(size_t) 3 ) ) : NULL;
    pic->cover = pic->pix + size;
    memset( pic->cover, 0, size );
    memset( depth, 0, size * sizeof(float) );

    for( i=0, base=0; i<num; i++ )
    {
        const model_mesh_t *  m = & meshes[i];
        tri_skin = m->skin;
        for( k=0; k<m->num_tris; k++ )
        {
            const uint32_t *  t = m->tris + k*3;
            clip_and_draw( pic, & eyes[base + t[0]], & eyes[base + t[1]], & eyes[base + t[2]] );
        }
        base += m->num_verts;
    }
}

// From R_DrawVisSprite, which has set the column drawer, the light and the rows that may be drawn (dm_ceilingclip, dm_floorclip).
void  R_ModelSW_Draw( int picture, int x1, int x2 )
{
    model_pic_t *  pic;
    if( picture < 0 || picture >= num_pictures )  return;
    pic = & pictures[picture];
    if( ! pic->pix )
    {
        if( pic->w == 0 )  return;      // tried before
        make_picture( pic );
        if( ! pic->pix )  { pic->w = 0;  return; }
    }
    if( x1 < pic->x0 )  x1 = pic->x0;
    if( x2 > pic->x0 + pic->w - 1 )  x2 = pic->x0 + pic->w - 1;

    // One pixel of the source to one of the screen
    dc_iscale = FRACUNIT;
    dc_texheight = 0;
    for( dc_x=x1; dc_x<=x2; dc_x++ )
    {
        const byte *  cover = pic->cover + (size_t)( dc_x - pic->x0 ) * pic->h;
        const byte *  pix = pic->pix + (size_t)( dc_x - pic->x0 ) * pic->h;
        // In full colour, but not where the drawer changes the colours of the palette
        const uint32_t *  rgb = ( pic->rgb && ! ( colfunc == transcolfunc && dc_translucent_index == TRANSLU_fx1 ) )
                                ? pic->rgb + (size_t)( dc_x - pic->x0 ) * pic->h : NULL;
        int  y = dm_ceilingclip[dc_x] - pic->y0, last = dm_floorclip[dc_x] - pic->y0;
        if( y < 0 )  y = 0;
        if( last > pic->h - 1 )  last = pic->h - 1;
        while( y <= last )
        {
            int  start;
            while( y <= last && ! cover[y] )  y++;
            if( y > last )  break;
            start = y;
            while( y <= last && cover[y] )  y++;
            dc_yl = pic->y0 + start;
            dc_yh = pic->y0 + y - 1;
            dc_source = (byte *) pix + start;
            if( rgb )
            {
                dc_hires = rgb + start;
                dc_hires_mask = 0xFFFF;
                dc_hires_scale = FRACUNIT;
                dc_hires_holes = false;
            }
#ifdef MONSTER_VARY
            dc_y0 = dc_yl;
            dc_texturemid = 0;
#else
            dc_texturemid = (centery - dc_yl) << FRACBITS;
#endif
            fog_col_length = y - start;
            colfunc();
        }
    }
    dc_hires = NULL;
}
