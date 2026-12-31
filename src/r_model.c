// SPDX-License-Identifier: GPL-2.0-or-later
//
// 3D models in place of sprites: see r_model.h.
//
// The definitions are GZDoom's MODELDEF (the part of it that fits: doco/browser/10-models.md), and Legacy's old md2.dat.
// A model belongs to a sprite and a frame.  Files come from the loaded wads first, by the first 8 letters of their name,
// so that a room's PWADs carry them; then from the user's directories.

#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <math.h>

#include "doomincl.h"
#include "doomstat.h"
#include "d_main.h"
#include "info.h"
#include "infoext.h"
#include "m_misc.h"
#include "r_local.h"
#include "r_model.h"
#include "r_smooth.h"
#include "r_modelfile.h"
#include "tables.h"
#include "w_wad.h"
#include "z_zone.h"

consvar_t  cv_models = { "models", "On", CV_SAVE, CV_OnOff };

#define MAX_PARTS      8        // models of one definition, drawn together
#define MAX_SURFSKINS  32
#define MAX_FILE       (32*1024*1024)
#define MAX_SKIN       1024
#define MAX_MESHES     (MAX_PARTS * 64)
#define MAX_FRAME      1024

typedef struct {
    int         part, surface;      // surface -1: all
    char        name[64];
} skin_name_t;

typedef struct model_def_s {
    struct model_def_s * next;
    char        path[64];
    char        file[MAX_PARTS][64];
    skin_name_t skins[MAX_SURFSKINS];
    int         num_skins;
    float       scale[3], offset[3];
    float       yaw, pitch, roll;   // of the model in itself, degrees
    float       spin;               // turns a 200 tics
    boolean     no_lerp, momentum_pitch, wrap_frames;

    byte        state;              // 0 not loaded, 1 loaded, 2 cannot be used
    const mf_model_t *    model[MAX_PARTS];
    const model_skin_t ** skin[MAX_PARTS];      // by surface
} model_def_t;

typedef struct model_entry_s {
    struct model_entry_s * next;    // of the same sprite
    model_def_t *  def;
    uint32_t       spriteframe;
    int16_t        frame[MAX_PARTS];        // -1: this part is not drawn
    char *         framename[MAX_PARTS];    // until the model is loaded
} model_entry_t;

typedef struct loaded_model_s {
    struct loaded_model_s * next;
    mf_model_t *  model;            // NULL: tried, and cannot be used
    char          name[128];
} loaded_model_t;

static model_entry_t **  entries;           // by sprite
static unsigned int      num_entries;       // sprites in it
static model_def_t *     defs;
static loaded_model_t *  models;
static model_skin_t *    skin_list;
static int               read_wads = -1;    // numwadfiles when the definitions were read


// ---- Files -------------------------------------------------------------------------------------------------------

// The part after the last slash
static const char *  base_name( const char * name )
{
    const char * p, * base = name;
    for( p=name; *p; p++ )  if( *p == '/' || *p == '\\' )  base = p + 1;
    return base;
}

// A wad may come from another player: its names stay below the directories that are searched.
static boolean  safe_name( const char * name )
{
    return name[0] && name[0] != '/' && ! strstr( name, ".." ) && ! strchr( name, ':' ) && ! strchr( name, '\\' );
}

static byte *  read_whole_file( const char * filename, /*OUT*/ size_t * size )
{
    FILE *  f = fopen( filename, "rb" );
    byte *  data = NULL;
    long    n;
    if( ! f )  return NULL;
    if( fseek( f, 0, SEEK_END ) == 0 && (n = ftell( f )) > 0 && n <= MAX_FILE && fseek( f, 0, SEEK_SET ) == 0 )
    {
        data = malloc( n + 1 );
        if( data && fread( data, 1, n, f ) != (size_t) n )
        {
            free( data );
            data = NULL;
        }
        if( data )  data[n] = 0;
        *size = n;
    }
    fclose( f );
    return data;
}

// The directories of the user, one by one; NULL after the last.
static const char *  search_dir( int i )
{
    if( i == 0 )  return ".";
    if( i == 1 )  return ( legacyhome && legacyhome[0] ) ? legacyhome : ".";
    return ( i - 2 < MAX_NUM_DOOMWADDIR ) ? doomwaddir[i-2] : NULL;
}

static byte *  read_lump( lumpnum_t ln, /*OUT*/ size_t * size )
{
    uint32_t  n = W_LumpLength( ln );
    byte *    data;
    if( n == 0 || n > MAX_FILE )  return NULL;
    data = malloc( n + 1 );
    if( ! data )  return NULL;
    W_ReadLump( ln, data );
    data[n] = 0;
    *size = n;
    return data;
}

// What was a .pk3 (w_pk3.c) has its models and skins as lumps MDL00000 and on, and in MDLPATHS a line "MDL00000 models/imp/tris.md2"
// for each: whole paths, so many files called "skin.png" are no problem.
static byte *  find_pk3_file( const char * path, const char * name, int kind, /*OUT*/ size_t * size )
{
    char    want[2][300], full[300];
    byte *  data = NULL;
    int     w, i, k;

    k = strlen( path );
    snprintf( want[0], sizeof(want[0]), "%s%s%s", path, ( k && path[k-1] != '/' && path[k-1] != '\\' ) ? "/" : "", name );
    snprintf( want[1], sizeof(want[1]), "%s", name );
    for( k=0; k<2; k++ )
        for( i=0; want[k][i]; i++ )  want[k][i] = ( want[k][i] == '\\' ) ? '/' : tolower( (byte) want[k][i] );

    for( w=numwadfiles-1; w>=0 && ! data; w-- )
    {
        lumpnum_t  ln = W_CheckNumForNamePwad( "MDLPATHS", w, 0 );
        size_t     n;
        byte *     list = VALID_LUMP( ln ) ? read_lump( ln, & n ) : NULL;
        int        try;
        // the path as given, the same under models/, then any file of the name
        for( try=0; list && try<5 && ! data; try++ )
        {
            char * p, * nl;
            for( p = (char *) list; *p && ! data; p = nl )
            {
                char  lump[9], * at;
                nl = strchr( p, '\n' );
                nl = nl ? nl + 1 : p + strlen( p );
                if( nl - p < 11 || p[8] != ' ' )  continue;
                memcpy( lump, p, 8 );
                lump[8] = 0;
                snprintf( full, sizeof(full), "%.*s", (int)( nl - p - 10 ), p + 9 );
                at = ( try & 1 ) ? ( strncmp( full, "models/", 7 ) ? NULL : full + 7 ) : full;
                if( try == 4 ? strcmp( base_name( full ), base_name( want[1] ) ) : ( ! at || strcmp( at, want[try/2] ) ) )  continue;
                ln = W_CheckNumForNamePwad( lump, w, 0 );
                data = VALID_LUMP( ln ) ? read_lump( ln, size ) : NULL;
                if( data && MF_Kind( data, *size ) != kind )  { free( data );  data = NULL; }
            }
        }
        free( list );
    }
    return data;
}

// kind: that of MF_Kind.  Lumps have no type, and a model often has the name of its skin: the content decides.
static byte *  find_file( const char * path, const char * name, int kind, /*OUT*/ size_t * size )
{
    const char * base = base_name( name );
    char    lump[9], full[MAX_WADPATH + 256];
    byte *  data;
    int     i, w;

    data = find_pk3_file( path, name, kind, size );
    if( data )  return data;

    for( i=0; i<8 && base[i] && base[i] != '.'; i++ )  lump[i] = toupper( (byte) base[i] );
    lump[i] = 0;
    for( w=numwadfiles-1; w>=0 && i; w-- )
    {
        lumpnum_t  ln = W_CheckNumForNamePwad( lump, w, 0 );
        while( VALID_LUMP( ln ) )
        {
            byte  head[128];
            int   n = W_LumpLength( ln );
            if( n > (int) sizeof(head) )  n = sizeof(head);
            if( n >= 18 && W_ReadLumpHeader( ln, head, n ) == n && MF_Kind( head, n ) == kind
                && (data = read_lump( ln, size )) )
                return data;
            ln = W_CheckNumForNamePwad( lump, w, LUMPNUM( ln ) + 1 );
        }
    }

    if( ! safe_name( name ) || ( path[0] && ! safe_name( path ) ) )  return NULL;
    for( i=0; i < MAX_NUM_DOOMWADDIR + 2; i++ )
    {
        const char * dir = search_dir( i );
        const char * slash = ( path[0] && path[ strlen( path ) - 1 ] != '/' ) ? "/" : "";
        if( ! dir )  continue;
        for( w=0; w<4; w++ )
        {
            if( w < 2 )
                snprintf( full, sizeof(full), "%s/%s%s%s%s", dir, w ? "models/" : "", path, slash, name );
            else
                snprintf( full, sizeof(full), "%s/%s/%s", dir, ( w == 2 ) ? "models" : "md2", base );
            full[ sizeof(full)-1 ] = 0;
            data = read_whole_file( full, size );
            if( data )  return data;
        }
    }
    return NULL;
}

static const mf_model_t *  get_model( const char * path, const char * name )
{
    char    key[128];
    size_t  size = 0;
    byte *  data;
    loaded_model_t * lm;

    snprintf( key, sizeof(key), "%s|%s", path, name );
    for( lm=models; lm; lm=lm->next )  if( ! strcasecmp( lm->name, key ) )  return lm->model;

    lm = calloc( 1, sizeof(*lm) );
    if( ! lm )  return NULL;
    strcpy( lm->name, key );
    lm->next = models;
    models = lm;
    data = find_file( path, name, 1, & size );
    if( ! data )
        GenPrintf( EMSG_warn, "Model %s: not found\n", name );
    else
    {
        lm->model = MF_Read_Model( data, size );
        if( ! lm->model )  GenPrintf( EMSG_warn, "Model %s: %s\n", name, mf_error );
        free( data );
    }
    return lm->model;
}


// ---- Skins -------------------------------------------------------------------------------------------------------

// The nearest colour of the game's palette, without the gamma that is in V_GetColor.  A colour of the palette is found exactly;
// for others the 32x32x32 cubes of the colours are enough.
static byte  nearest_colour( int r, int g, int b )
{
#define CUBE(r,g,b)  ((((r) >> 3) << 10) | (((g) >> 3) << 5) | ((b) >> 3))
    static byte      playpal[768];
    static uint16_t  nearest[32768];            // of a cube, + 1
    static uint16_t  first[32768], next[256];   // the palette's colours in a cube, + 1
    static int       wads = -1;
    int   key = CUBE( r, g, b ), i;

    if( wads != numwadfiles )
    {
        lumpnum_t  ln = W_CheckNumForName( "PLAYPAL" );
        memset( nearest, 0, sizeof(nearest) );
        memset( first, 0, sizeof(first) );
        if( VALID_LUMP( ln ) )  W_ReadLumpHeader( ln, playpal, 768 );
        for( i=255; i>=0; i-- )
        {
            int  c = CUBE( playpal[i*3], playpal[i*3+1], playpal[i*3+2] );
            next[i] = first[c];
            first[c] = i + 1;
        }
        wads = numwadfiles;
    }
    for( i=first[key]; i; i=next[i-1] )
        if( playpal[i*3-3] == r && playpal[i*3-2] == g && playpal[i*3-1] == b )  return i - 1;
    if( ! nearest[key] )
    {
        int  mr = (r & ~7) + 4, mg = (g & ~7) + 4, mb = (b & ~7) + 4, best = 0x7FFFFFFF;
        for( i=0; i<256; i++ )
        {
            int  dr = playpal[i*3] - mr, dg = playpal[i*3+1] - mg, db = playpal[i*3+2] - mb;
            int  d = dr*dr + dg*dg + db*db;
            if( d < best )  { best = d;  nearest[key] = i + 1; }
        }
    }
    return nearest[key] - 1;
#undef CUBE
}

// Both sides to a power of 2, not above MAX_SKIN
static int  pow2_side( int n )
{
    int  p = 1;
    while( p < n && p < MAX_SKIN )  p <<= 1;
    return p;
}

// NULL when there is none, or it cannot be used
static const model_skin_t *  get_skin( const char * path, const char * name )
{
    char    key[128];
    size_t  size = 0, i, n;
    byte *  data;
    mf_image_t *    im = NULL;
    model_skin_t *  sk;

    snprintf( key, sizeof(key), "%s|%s", path, name );
    for( sk=skin_list; sk; sk=sk->next )  if( ! strcasecmp( sk->name, key ) )  return sk->rgba ? sk : NULL;

    sk = calloc( 1, sizeof(*sk) );
    if( ! sk )  return NULL;
    strcpy( sk->name, key );
    sk->next = skin_list;
    skin_list = sk;
    data = find_file( path, name, 2, & size );
    if( ! data )  return NULL;      // the caller tries other names
    im = MF_Read_Image( data, size );
    free( data );
    if( ! im )
    {
        GenPrintf( EMSG_warn, "Model skin %s: %s\n", name, mf_error );
        return NULL;
    }
    sk->width = pow2_side( im->width );
    sk->height = pow2_side( im->height );
    n = (size_t) sk->width * sk->height;
    sk->rgba = MF_Scale_Image( im, sk->width, sk->height );
    sk->pal = malloc( n );
    if( ! sk->rgba || ! sk->pal )
    {
        free( sk->rgba );
        free( sk->pal );
        sk->rgba = sk->pal = NULL;
        MF_Free_Image( im );
        return NULL;
    }
    MF_Free_Image( im );
    for( i=0; i<n; i++ )
    {
        const byte * c = sk->rgba + i*4;
        sk->pal[i] = nearest_colour( c[0], c[1], c[2] );
        if( c[3] < 128 )  sk->has_holes = true;
    }
    return sk;
}

// For a surface whose skin is not there: grey
static const model_skin_t *  no_skin( void )
{
    static model_skin_t  grey;
    static byte  rgba[4] = { 128, 128, 128, 255 }, pal[1];
    grey.width = grey.height = 1;
    grey.rgba = rgba;
    grey.pal = pal;
    pal[0] = nearest_colour( 128, 128, 128 );
    return & grey;
}


// ---- Definitions -------------------------------------------------------------------------------------------------

typedef struct {
    const char *  p;
    const char *  where;            // for messages
    int           line;
    boolean       ended;
    boolean       newline;          // the token is the first of a line
    char          tok[128];
} parser_t;

static boolean  next_token( parser_t * ps )
{
    int  n = 0;
    const char * p = ps->p;
    ps->newline = false;
    for(;;)
    {
        while( *p && isspace( (byte) *p ) )
            if( *p++ == '\n' )  { ps->line++;  ps->newline = true; }
        if( p[0] == '/' && p[1] == '/' )
            while( *p && *p != '\n' )  p++;
        else if( p[0] == '/' && p[1] == '*' )
        {
            for( p+=2; *p && ! ( p[0] == '*' && p[1] == '/' ); p++ )  if( *p == '\n' )  ps->line++;
            if( *p )  p += 2;
        }
        else  break;
    }
    ps->tok[0] = 0;
    if( ! *p )
    {
        ps->p = p;
        ps->ended = true;
        return false;
    }
    if( *p == '{' || *p == '}' )
        ps->tok[n++] = *p++;
    else if( *p == '"' )
    {
        for( p++; *p && *p != '"' && *p != '\n'; p++ )
            if( n < (int) sizeof(ps->tok) - 1 )  ps->tok[n++] = *p;
        if( *p == '"' )  p++;
    }
    else
        for( ; *p && ! isspace( (byte) *p ) && *p != '{' && *p != '}' && *p != '"'; p++ )
            if( n < (int) sizeof(ps->tok) - 1 )  ps->tok[n++] = *p;
    ps->tok[n] = 0;
    ps->p = p;
    return true;
}

// Another word on this line?
static boolean  more_on_line( const parser_t * ps )
{
    const char * p = ps->p;
    while( *p == ' ' || *p == '\t' || *p == '\r' )  p++;
    return *p && *p != '\n' && *p != '}' && ! ( p[0] == '/' && ( p[1] == '/' || p[1] == '*' ) );
}

static float  next_float( parser_t * ps, float limit )
{
    float  v;
    if( ! more_on_line( ps ) )  return 0;
    next_token( ps );
    v = atof( ps->tok );
    return ( v >= -limit && v <= limit ) ? v : 0;
}

static int  next_int( parser_t * ps )
{
    if( ! more_on_line( ps ) )  return -1;
    next_token( ps );
    return isdigit( (byte) ps->tok[0] ) ? atoi( ps->tok ) : -1;
}

static void  complain( const parser_t * ps, const char * what )
{
    GenPrintf( EMSG_warn, "%s, line %i: %s\n", ps->where, ps->line, what );
}

static int  sprite_of_name( const char * name )
{
    unsigned int  i;
    if( strlen( name ) != 4 )  return -1;
    for( i=0; i<num_entries; i++ )
    {
        const char * sn = sprite_name( i );
        if( sn && ! strncasecmp( sn, name, 4 ) )  return i;
    }
    return -1;
}

static model_def_t *  new_def( void )
{
    model_def_t *  d = calloc( 1, sizeof(*d) );
    if( ! d )  I_Error( "Models: no memory\n" );
    d->scale[0] = d->scale[1] = d->scale[2] = 1;
    d->next = defs;
    defs = d;
    return d;
}

// The entry of a definition for a frame of a sprite. A later definition for the same frame goes before an earlier one.
static model_entry_t *  get_entry( model_def_t * def, int sprite, uint32_t spriteframe )
{
    model_entry_t *  e;
    int  i;
    for( e=entries[sprite]; e; e=e->next )  if( e->def == def && e->spriteframe == spriteframe )  return e;
    e = calloc( 1, sizeof(*e) );
    if( ! e )  I_Error( "Models: no memory\n" );
    e->def = def;
    e->spriteframe = spriteframe;
    for( i=0; i<MAX_PARTS; i++ )  e->frame[i] = -1;
    e->next = entries[sprite];
    entries[sprite] = e;
    return e;
}

static void  add_skin( model_def_t * d, int part, int surface, const char * name )
{
    skin_name_t *  s = & d->skins[ d->num_skins ];
    if( part < 0 || part >= MAX_PARTS || d->num_skins >= MAX_SURFSKINS )  return;
    s->part = part;
    s->surface = surface;
    dl_strncpy( s->name, name, sizeof(s->name) );
    d->num_skins++;
}

static void  parse_modeldef( const char * text, const char * where )
{
    static const char * const  ignored[] = { "Rotation-Vector", "Rotation-Center", "InterpolateDoubledFrames", "UseActorPitch", "UseActorRoll",
        "InheritActorPitch", "InheritActorRoll", "DontCullBackfaces", "UseRotationCenter", "Skin-Lump", "ScaleWeaponFOV",
        "CorrectPixelStretch", "ForceCullBackfaces", NULL };
    parser_t  ps;
    boolean   told_sprite = false;

    memset( & ps, 0, sizeof(ps) );
    ps.p = text;
    ps.where = where;
    ps.line = 1;
    while( next_token( & ps ) )
    {
        model_def_t *  d;
        if( ! strcasecmp( ps.tok, "#include" ) )
        {
            complain( & ps, "#include is not read (scripts/models2wad.py puts it all in one)" );
            next_token( & ps );
            continue;
        }
        if( strcasecmp( ps.tok, "Model" ) )  { complain( & ps, "'Model' expected" );  return; }
        next_token( & ps );         // the class: a sprite is enough here
        if( ! next_token( & ps ) || strcmp( ps.tok, "{" ) )  { complain( & ps, "'{' expected" );  return; }
        d = new_def();
        while( next_token( & ps ) && strcmp( ps.tok, "}" ) )
        {
            char  key[128];
            int   part, n;
            strcpy( key, ps.tok );
            if( ! strcasecmp( key, "Path" ) )
            {
                next_token( & ps );
                dl_strncpy( d->path, ps.tok, sizeof(d->path) );
            }
            else if( ! strcasecmp( key, "Model" ) )
            {
                part = next_int( & ps );
                next_token( & ps );
                if( part < 0 || part >= MAX_PARTS )  complain( & ps, "a model's number is 0 to 7" );
                else  dl_strncpy( d->file[part], ps.tok, sizeof(d->file[part]) );
            }
            else if( ! strcasecmp( key, "Skin" ) )
            {
                part = next_int( & ps );
                next_token( & ps );
                add_skin( d, part, -1, ps.tok );
            }
            else if( ! strcasecmp( key, "SurfaceSkin" ) )
            {
                part = next_int( & ps );
                n = next_int( & ps );
                next_token( & ps );
                add_skin( d, part, n, ps.tok );
            }
            else if( ! strcasecmp( key, "Scale" ) || ! strcasecmp( key, "Offset" ) )
            {
                float * v = ( toupper( (byte) key[0] ) == 'S' ) ? d->scale : d->offset;
                for( n=0; n<3; n++ )  v[n] = next_float( & ps, 10000 );
            }
            else if( ! strcasecmp( key, "ZOffset" ) )  d->offset[2] = next_float( & ps, 10000 );
            else if( ! strcasecmp( key, "AngleOffset" ) )  d->yaw = next_float( & ps, 36000 );
            else if( ! strcasecmp( key, "PitchOffset" ) )  d->pitch = next_float( & ps, 36000 );
            else if( ! strcasecmp( key, "RollOffset" ) )  d->roll = next_float( & ps, 36000 );
            else if( ! strcasecmp( key, "Rotating" ) )  { if( d->spin == 0 )  d->spin = 1; }
            else if( ! strcasecmp( key, "Rotation-Speed" ) )  d->spin = next_float( & ps, 1000 );
            else if( ! strcasecmp( key, "NoInterpolation" ) )  d->no_lerp = true;
            else if( ! strcasecmp( key, "PitchFromMomentum" ) )  d->momentum_pitch = true;
            else if( ! strcasecmp( key, "FrameIndex" ) || ! strcasecmp( key, "Frame" ) )
            {
                int   sprite, sf;
                char  letter;
                next_token( & ps );
                sprite = sprite_of_name( ps.tok );
                if( sprite < 0 && ! told_sprite )
                {
                    told_sprite = true;     // a pack may have models for another game
                    complain( & ps, "a sprite that this game does not have (told once)" );
                }
                next_token( & ps );
                letter = toupper( (byte) ps.tok[0] );
                sf = letter - 'A';
                part = next_int( & ps );
                next_token( & ps );
                if( sprite < 0 )  continue;
                if( sf < 0 || part < 0 || part >= MAX_PARTS )  { complain( & ps, "a wrong frame" );  continue; }
                if( key[5] )        // FrameIndex
                {
                    n = atoi( ps.tok );
                    get_entry( d, sprite, sf )->frame[part] = ( n < 0 || n > MAX_FRAME ) ? -1 : n;
                }
                else
                {
                    model_entry_t *  e = get_entry( d, sprite, sf );
                    free( e->framename[part] );
                    e->framename[part] = strdup( ps.tok );
                }
            }
            else
            {
                for( n=0; ignored[n] && strcasecmp( key, ignored[n] ); n++ ) ;
                if( ! ignored[n] )  complain( & ps, key );
                while( more_on_line( & ps ) )  next_token( & ps );
            }
        }
        if( ps.ended )  { complain( & ps, "'}' expected" );  return; }
    }
}

// Legacy's own: SPRITE file scale offset.  All frames of the sprite; the frame of the model has the same number.  Vertices were
// halved when they were drawn.  The offset went north; it was meant to go up.
static void  parse_md2dat( const char * text, const char * where )
{
    parser_t  ps;
    memset( & ps, 0, sizeof(ps) );
    ps.p = text;
    ps.where = where;
    ps.line = 1;
    while( next_token( & ps ) )
    {
        int    sprite = sprite_of_name( ps.tok ), f;
        float  scale, offset;
        char   file[64];
        model_def_t *  d;
        if( ps.tok[0] == '#' )  { while( more_on_line( & ps ) )  next_token( & ps );  continue; }
        if( sprite < 0 )  complain( & ps, "not a sprite of this game" );
        if( ! more_on_line( & ps ) )  { complain( & ps, "SPRITE file scale offset expected" );  continue; }
        next_token( & ps );
        dl_strncpy( file, ps.tok, sizeof(file) );
        scale = next_float( & ps, 10000 );
        offset = next_float( & ps, 10000 );
        if( sprite < 0 || scale <= 0 )  continue;
        d = new_def();
        strcpy( d->path, "md2" );
        strcpy( d->file[0], file );
        d->scale[0] = d->scale[1] = d->scale[2] = scale / 2;
        d->offset[2] = offset;
        d->wrap_frames = true;
        for( f=0; f<64; f++ )  get_entry( d, sprite, f )->frame[0] = f;
    }
}

static void  free_all( void )
{
    unsigned int  i;
    int  k;
#ifdef HWRENDER
    HWR_Model_FreeSkins( skin_list );
#endif
    for( i=0; i<num_entries; i++ )
        while( entries[i] )
        {
            model_entry_t * e = entries[i];
            entries[i] = e->next;
            for( k=0; k<MAX_PARTS; k++ )  free( e->framename[k] );
            free( e );
        }
    free( entries );
    entries = NULL;
    num_entries = 0;
    while( defs )
    {
        model_def_t * d = defs;
        defs = d->next;
        for( k=0; k<MAX_PARTS; k++ )  free( d->skin[k] );
        free( d );
    }
    while( models )
    {
        loaded_model_t * m = models;
        models = m->next;
        MF_Free_Model( m->model );
        free( m );
    }
    while( skin_list )
    {
        model_skin_t * s = skin_list;
        skin_list = s->next;
        free( s->rgba );
        free( s->pal );
        free( s );
    }
}

void  R_Model_Setup( void )
{
    static const char * const  texts[3][3] = { { "models/modeldef.txt", "models/MODELDEF.txt", "models/MODELDEF" },
                                               { "modeldef.txt", "MODELDEF.txt", "MODELDEF" }, { "md2.dat", "md2/md2.dat", NULL } };
    int     kind, dir, i, w;
    size_t  size;

    if( ! cv_models.EV || read_wads == numwadfiles )  return;
    free_all();
    read_wads = numwadfiles;
    num_entries = numsprites;
    entries = calloc( num_entries + 1, sizeof(*entries) );
    if( ! entries )  I_Error( "Models: no memory\n" );

    // The last definition of a frame counts: the user's directories, then the wads in their order.
    for( kind=2; kind>=0; kind-- )
    {
        byte *  text = NULL;
        char    full[MAX_WADPATH + 64];
        for( dir=0; dir < MAX_NUM_DOOMWADDIR + 2 && ! text; dir++ )
        {
            const char * root = search_dir( dir );
            for( i=0; i<3 && root && texts[kind][i] && ! text; i++ )
            {
                snprintf( full, sizeof(full), "%s/%s", root, texts[kind][i] );
                text = read_whole_file( full, & size );
            }
        }
        if( ! text )  continue;
        if( kind == 2 )  parse_md2dat( (char *) text, full );
        else  parse_modeldef( (char *) text, full );
        free( text );
    }
    for( w=0; w<numwadfiles; w++ )
    {
        lumpnum_t  ln = W_CheckNumForNamePwad( "MODELDEF", w, 0 );
        while( VALID_LUMP( ln ) )
        {
            byte *  text = read_lump( ln, & size );
            char    where[64];
            snprintf( where, sizeof(where), "MODELDEF in %s", base_name( wadfiles[w]->filename ) );
            if( text )  parse_modeldef( (char *) text, where );
            free( text );
            ln = W_CheckNumForNamePwad( "MODELDEF", w, LUMPNUM( ln ) + 1 );
        }
    }
}

// The models and skins of a definition, when a thing with it is seen for the first time
static void  load_def( model_def_t * d )
{
    int  p, s, k;
    unsigned int  i;
    model_entry_t *  e;

    d->state = 2;
    for( p=0; p<MAX_PARTS; p++ )
    {
        const mf_model_t *  m;
        if( ! d->file[p][0] )  continue;
        m = get_model( d->path, d->file[p] );
        if( ! m )  return;          // the sprite is better than half a model
        d->skin[p] = calloc( m->numsurfaces, sizeof(*d->skin[p]) );
        if( ! d->skin[p] )  return;
        d->model[p] = m;
        for( s=0; s<m->numsurfaces; s++ )
        {
            const model_skin_t *  sk = NULL;
            const char * own = m->surfaces[s].skin;
            for( k=0; k<d->num_skins; k++ )     // the one for this surface before the one for all
                if( d->skins[k].part == p && d->skins[k].surface == s )  sk = get_skin( d->path, d->skins[k].name );
            for( k=0; k<d->num_skins && ! sk; k++ )
                if( d->skins[k].part == p && d->skins[k].surface < 0 )  sk = get_skin( d->path, d->skins[k].name );
            if( ! sk && own[0] )  sk = get_skin( d->path, base_name( own ) );
            if( ! sk )
            {
                GenPrintf( EMSG_warn, "Model %s: no skin for surface %i (%s)\n", d->file[p], s, own );
                sk = no_skin();
            }
            d->skin[p][s] = sk;
        }
        for( i=0; i<num_entries; i++ )
            for( e=entries[i]; e; e=e->next )
            {
                if( e->def != d )  continue;
                if( e->framename[p] )
                {
                    for( k=0; k<m->numframes && strcasecmp( m->framenames[k], e->framename[p] ); k++ ) ;
                    if( k == m->numframes )
                        GenPrintf( EMSG_warn, "Model %s: no frame %s\n", d->file[p], e->framename[p] );
                    else
                        e->frame[p] = k;
                    free( e->framename[p] );
                    e->framename[p] = NULL;
                }
                if( e->frame[p] >= m->numframes )
                {
                    if( ! d->wrap_frames )
                        GenPrintf( EMSG_warn, "Model %s: no frame %i\n", d->file[p], e->frame[p] );
                    e->frame[p] = d->wrap_frames ? e->frame[p] % m->numframes : 0;
                }
            }
        d->state = 1;
    }
    // a frame of a part that is not there
    for( i=0; i<num_entries; i++ )
        for( e=entries[i]; e; e=e->next )
            for( p=0; p<MAX_PARTS && e->def == d; p++ )  if( ! d->model[p] )  e->frame[p] = -1;
}


// ---- A thing -----------------------------------------------------------------------------------------------------

static const model_entry_t *  find_entry( unsigned int sprite, uint32_t frame )
{
    const model_entry_t *  e;
    if( sprite >= num_entries )  return NULL;
    frame &= FF_FRAMEMASK;
    for( e=entries[sprite]; e; e=e->next )
    {
        if( e->spriteframe != frame )  continue;
        if( e->def->state == 0 )  load_def( e->def );
        if( e->def->state == 1 )  return e;
    }
    return NULL;
}

boolean  R_Model_Find( const mobj_t * mo, model_pose_t * pose )
{
    const model_entry_t *  e, * n;
    const model_def_t *    d;
    const state_t *        st = mo->state;
    float  r = 0, lo = 1e9f, hi = -1e9f, sr;
    int    p, k;

    if( ! cv_models.EV || ! num_entries )  return false;
    // The model is of the sprite: another skin of the player is not in it.
    if( mo->skin && mo->skin != (void *) skins[0] )  return false;
    e = find_entry( mo->sprite, mo->frame );
    if( ! e )  return false;
    d = e->def;

    pose->def = d;
    pose->entry = e;
    pose->next = NULL;
    pose->lerp = 0;
    if( ! d->no_lerp && st && mo->tics > 0 && st->tics > 0 && mo->tics <= st->tics && st->nextstate > S_NULL )
    {
        const state_t *  ns = & states[ st->nextstate ];
        // The state may have been given another look (a dead player's, for one).
        if( st->sprite == mo->sprite && (st->frame & FF_FRAMEMASK) == (mo->frame & FF_FRAMEMASK) )
        {
            n = find_entry( ns->sprite, ns->frame );
            if( n && n->def == d && n != e )
            {
                pose->next = n;
                pose->lerp = (float) (st->tics - mo->tics + smooth_anim) / st->tics;
            }
        }
    }

    for( p=0; p<MAX_PARTS; p++ )
        for( k=0; k<2; k++ )
        {
            const model_entry_t *  u = k ? pose->next : e;
            const float *  b;
            if( ! u || u->frame[p] < 0 )  continue;
            b = d->model[p]->box[ u->frame[p] ];
            if( b[0] > r )  r = b[0];
            if( b[1] < lo )  lo = b[1];
            if( b[2] > hi )  hi = b[2];
        }
    if( lo > hi )  return false;    // nothing in this frame
    sr = fmaxf( fabsf( d->scale[0] ), fabsf( d->scale[1] ) );
    if( d->pitch != 0 || d->roll != 0 || d->momentum_pitch )
    {
        // in any position
        float  far = fmaxf( fabsf( lo ), fabsf( hi ) );
        r = sqrtf( r*r + far*far ) * fmaxf( sr, fabsf( d->scale[2] ) );
        if( d->momentum_pitch )  r += fabsf( d->offset[2] );
        lo = -r;
        hi = r;
    }
    else
    {
        r *= sr;
        lo *= d->scale[2];
        hi *= d->scale[2];
        if( lo > hi )  { float t = lo;  lo = hi;  hi = t; }
    }
    pose->radius = r + sqrtf( d->offset[0]*d->offset[0] + d->offset[1]*d->offset[1] );
    pose->zmin = lo + d->offset[2];
    pose->zmax = hi + d->offset[2];
    return pose->radius < 8192 && pose->zmin > -8192 && pose->zmax < 8192;
}

typedef float  mat3_t[3][3];

static void  mat_mul( mat3_t a, mat3_t b, /*OUT*/ mat3_t c )
{
    int  i, k;
    mat3_t  t;
    for( i=0; i<3; i++ )
        for( k=0; k<3; k++ )
            t[i][k] = a[i][0]*b[0][k] + a[i][1]*b[1][k] + a[i][2]*b[2][k];
    memcpy( c, t, sizeof(t) );
}

// Turned left by yaw, nose up by pitch, to the right side by roll.  Radians.
static void  mat_angles( float yaw, float pitch, float roll, /*OUT*/ mat3_t m )
{
    float   cy = cosf( yaw ), sy = sinf( yaw ), cp = cosf( pitch ), sp = sinf( pitch ), cr = cosf( roll ), sr = sinf( roll );
    mat3_t  y = { { cy, -sy, 0 }, { sy, cy, 0 }, { 0, 0, 1 } }, p = { { cp, 0, -sp }, { 0, 1, 0 }, { sp, 0, cp } };
    mat3_t  r = { { 1, 0, 0 }, { 0, cr, -sr }, { 0, sr, cr } };
    mat_mul( y, p, m );
    mat_mul( m, r, m );
}

#define RADIANS(deg)  ((deg) * (float) (M_PI / 180))

int  R_Model_Pose( const mobj_t * mo, const model_pose_t * pose, const model_mesh_t ** meshes_out )
{
    // Where the light comes from: above, and a little from the side, so that a model has a form.
    static const float  light[3] = { 0.36f, 0.48f, 0.8f };
    static model_mesh_t      meshes[MAX_MESHES];
    static model_vertex_t *  verts;
    static uint32_t          max_verts;

    const model_def_t *  d = pose->def;
    boolean   bright = (mo->frame & FF_FULLBRIGHT) != 0;
    uint32_t  total = 0;
    int       p, s, i, k, num = 0;
    mat3_t    own, world, scaled, m, mn;
    float     org[3], pitch = 0, f = pose->lerp, spin = 0;
    model_vertex_t *  v;

    for( p=0; p<MAX_PARTS; p++ )
        if( pose->entry->frame[p] >= 0 )
            for( s=0; s<d->model[p]->numsurfaces; s++ )  total += d->model[p]->surfaces[s].numverts;
    if( total > max_verts )
    {
        free( verts );
        max_verts = total + total / 2;
        verts = malloc( max_verts * sizeof(*verts) );
        if( ! verts )  { max_verts = 0;  return 0; }
    }

    // own turn, then the scale and the offset, then the thing's angles, then its place
    mat_angles( RADIANS( d->yaw ), RADIANS( d->pitch ), RADIANS( d->roll ), own );
    if( d->momentum_pitch && ( mo->momx || mo->momy || mo->momz ) )
    {
        float  mx = FIXED_TO_FLOAT( mo->momx ), my = FIXED_TO_FLOAT( mo->momy );
        pitch = atan2f( FIXED_TO_FLOAT( mo->momz ), sqrtf( mx*mx + my*my ) );
    }
    if( d->spin != 0 )  spin = fmodf( (leveltime + smooth_anim) * (d->spin / 200), 1.0f ) * (float) (2 * M_PI);
    mat_angles( mo->angle * (float) (M_PI / 2147483648.0), pitch, 0, world );
    if( spin != 0 )
    {
        mat3_t  sm;
        mat_angles( spin, 0, 0, sm );
        mat_mul( world, sm, world );
    }
    for( i=0; i<3; i++ )
        for( k=0; k<3; k++ )  scaled[i][k] = world[i][k] * d->scale[k];
    mat_mul( scaled, own, m );
    for( i=0; i<3; i++ )        // of a normal: the scale the other way
        for( k=0; k<3; k++ )  scaled[i][k] = ( d->scale[k] != 0 ) ? world[i][k] / d->scale[k] : 0;
    mat_mul( scaled, own, mn );
    org[0] = FIXED_TO_FLOAT( mo->x );
    org[1] = FIXED_TO_FLOAT( mo->y );
    org[2] = FIXED_TO_FLOAT( mo->z );
    if( (mo->flags2 & MF2_FEETARECLIPPED) && mo->subsector && mo->z <= mo->subsector->sector->floorheight )  org[2] -= 10;
    for( i=0; i<3; i++ )
        for( k=0; k<3; k++ )  org[i] += world[i][k] * d->offset[k];

    v = verts;
    for( p=0; p<MAX_PARTS; p++ )
    {
        int  fa = pose->entry->frame[p], fb;
        if( fa < 0 )  continue;
        fb = ( pose->next && pose->next->frame[p] >= 0 ) ? pose->next->frame[p] : fa;
        for( s=0; s<d->model[p]->numsurfaces && num < MAX_MESHES; s++ )
        {
            const mf_surface_t *  sf = & d->model[p]->surfaces[s];
            const float *   a = sf->xyz + (size_t) fa * sf->numverts * 3, * b = sf->xyz + (size_t) fb * sf->numverts * 3;
            const int8_t *  na = sf->normals + (size_t) fa * sf->numverts * 3, * nb = sf->normals + (size_t) fb * sf->numverts * 3;
            model_mesh_t *  me = & meshes[num++];
            me->skin = d->skin[p][s];
            me->verts = v;
            me->tris = sf->tris;
            me->num_verts = sf->numverts;
            me->num_tris = sf->numtris;
            for( i=0; i<sf->numverts; i++, v++, a+=3, b+=3, na+=3, nb+=3 )
            {
                float  x = a[0] + (b[0]-a[0])*f, y = a[1] + (b[1]-a[1])*f, z = a[2] + (b[2]-a[2])*f;
                v->x = org[0] + m[0][0]*x + m[0][1]*y + m[0][2]*z;
                v->y = org[1] + m[1][0]*x + m[1][1]*y + m[1][2]*z;
                v->z = org[2] + m[2][0]*x + m[2][1]*y + m[2][2]*z;
                v->s = sf->st[i*2];
                v->t = sf->st[i*2+1];
                v->shade = 1;
                if( ! bright )
                {
                    float  nx = na[0] + (nb[0]-na[0])*f, ny = na[1] + (nb[1]-na[1])*f, nz = na[2] + (nb[2]-na[2])*f;
                    float  wx = mn[0][0]*nx + mn[0][1]*ny + mn[0][2]*nz, wy = mn[1][0]*nx + mn[1][1]*ny + mn[1][2]*nz;
                    float  wz = mn[2][0]*nx + mn[2][1]*ny + mn[2][2]*nz, l = wx*wx + wy*wy + wz*wz;
                    if( l > 0 )  v->shade = 0.85f + 0.3f * (wx*light[0] + wy*light[1] + wz*light[2]) / sqrtf( l );
                    if( v->shade > 1 )  v->shade = 1;
                }
            }
        }
    }
    *meshes_out = meshes;
    return num;
}
