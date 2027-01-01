#include "SetViewRoomScanner.h"

// Winding: Unreal draws a triangle (A, B, C) from the side opposite the
// standard cross product (B - A) x (C - A). UKismetProceduralMeshLibrary::
// GenerateBoxMesh is the reference: its +Z top face is (v0, v1, v3) with
// (v1 - v0) x (v3 - v0) pointing -Z. Every quad below follows that rule.
namespace
{
	// Two triangles for quad (Q0..Q3), front side facing away from (Q1-Q0) x (Q2-Q0).
	void AddQuad(TArray<int32>& Triangles, int32 Q0, int32 Q1, int32 Q2, int32 Q3)
	{
		Triangles.Add(Q0); Triangles.Add(Q1); Triangles.Add(Q2);
		Triangles.Add(Q0); Triangles.Add(Q2); Triangles.Add(Q3);
	}
}

ASetViewRoomScanner::ASetViewRoomScanner()
{
	PrimaryActorTick.bCanEverTick = false;

	ProceduralMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("ProceduralMesh"));
	RootComponent = ProceduralMesh;
	ProceduralMesh->bUseAsyncCooking = true;
	ProceduralMesh->SetCollisionEnabled(ECollisionEnabled::QueryAndPhysics);
}

void ASetViewRoomScanner::ClearScanMesh()
{
	if (ProceduralMesh)
	{
		ProceduralMesh->ClearAllMeshSections();
	}
	DetectedPlanes.Empty();
}

void ASetViewRoomScanner::ReconstructRoomFromPointCloud(const TArray<FVector>& Positions, const TArray<FColor>& Colors)
{
	if (!ProceduralMesh || Positions.Num() < 3) return;

	TArray<FVector> Vertices;
	TArray<int32> Triangles;
	TArray<FVector> Normals;
	TArray<FVector2D> UV0;
	TArray<FColor> VertexColors;
	TArray<FProcMeshTangent> Tangents;

	// Triangulate or generate point quads for point clouds
	for (int32 i = 0; i < Positions.Num(); ++i)
	{
		FVector P = Positions[i];
		FColor C = (i < Colors.Num()) ? Colors[i] : FColor::White;

		float QuadSize = 4.0f; // 4cm splat quad
		int32 BaseIdx = Vertices.Num();

		Vertices.Add(P + FVector(0, -QuadSize, -QuadSize));
		Vertices.Add(P + FVector(0,  QuadSize, -QuadSize));
		Vertices.Add(P + FVector(0,  QuadSize,  QuadSize));
		Vertices.Add(P + FVector(0, -QuadSize,  QuadSize));

		Normals.Add(FVector(1, 0, 0));
		Normals.Add(FVector(1, 0, 0));
		Normals.Add(FVector(1, 0, 0));
		Normals.Add(FVector(1, 0, 0));

		UV0.Add(FVector2D(0, 0));
		UV0.Add(FVector2D(1, 0));
		UV0.Add(FVector2D(1, 1));
		UV0.Add(FVector2D(0, 1));

		VertexColors.Add(C);
		VertexColors.Add(C);
		VertexColors.Add(C);
		VertexColors.Add(C);

		// (v1 - v0) x (v2 - v0) points +X for this vertex order, so (0, 1, 2)
		// faced -X while the normals said +X: the splats were back faces from
		// the side they claimed to face. Reversed to (0, 3, 2), (0, 2, 1).
		AddQuad(Triangles, BaseIdx + 0, BaseIdx + 3, BaseIdx + 2, BaseIdx + 1);
	}

	ProceduralMesh->CreateMeshSection(0, Vertices, Triangles, Normals, UV0, VertexColors, Tangents, true);
	if (ScanMaterial)
	{
		ProceduralMesh->SetMaterial(0, ScanMaterial);
	}
}

void ASetViewRoomScanner::GenerateArchitecturalWallPlanes(const TArray<FSetViewPlaneAnchor>& Planes, float WallThicknessCm)
{
	if (!ProceduralMesh || Planes.Num() == 0) return;

	DetectedPlanes.Reset(Planes.Num());
	TArray<FVector> Vertices;
	TArray<int32> Triangles;
	TArray<FVector> Normals;
	TArray<FVector2D> UV0;
	TArray<FColor> VertexColors;
	TArray<FProcMeshTangent> Tangents;
	const float Thickness = FMath::Max(0.0f, WallThicknessCm);

	for (const FSetViewPlaneAnchor& Source : Planes)
	{
		// The anchor's normal may arrive unnormalised (it went straight into
		// the vertex normals and skewed the lighting) or as zero (skip: there
		// is no plane to build).
		const FVector N = Source.Normal.GetSafeNormal();
		if (N.IsNearlyZero() || !(Source.Extents.X > 0.0f) || !(Source.Extents.Y > 0.0f))
		{
			continue;
		}
		FSetViewPlaneAnchor Plane = Source;
		Plane.Normal = N;
		DetectedPlanes.Add(Plane);

		FVector Right = FVector::CrossProduct(N, FVector::UpVector).GetSafeNormal();
		if (Right.IsNearlyZero())
		{
			Right = FVector::CrossProduct(N, FVector::ForwardVector).GetSafeNormal();
		}
		// Up = Right x N, so (Right x Up) = -N: with the corner order below,
		// (v1 - v0) x (v2 - v0) points -N and the face is seen from the +N side.
		const FVector Up = FVector::CrossProduct(Right, N).GetSafeNormal();
		const float HalfW = Plane.Extents.X * 0.5f;
		const float HalfH = Plane.Extents.Y * 0.5f;
		const FVector2D UVMax(Plane.Extents.X / 100.0f, Plane.Extents.Y / 100.0f);

		// Front face on the plane, facing N; back face WallThicknessCm behind
		// it, facing -N, so the wall reads from both sides whichever way the
		// anchor's normal points (into the room or out of it).
		for (int32 Side = 0; Side < 2; ++Side)
		{
			const bool bBack = Side == 1;
			if (bBack && Thickness <= 0.0f)
			{
				break;
			}
			const FVector Origin = Plane.Center - (bBack ? N * Thickness : FVector::ZeroVector);
			const int32 BaseIdx = Vertices.Num();
			Vertices.Add(Origin - Right * HalfW - Up * HalfH);
			Vertices.Add(Origin + Right * HalfW - Up * HalfH);
			Vertices.Add(Origin + Right * HalfW + Up * HalfH);
			Vertices.Add(Origin - Right * HalfW + Up * HalfH);
			for (int32 j = 0; j < 4; ++j)
			{
				Normals.Add(bBack ? -N : N);
				VertexColors.Add(FColor(200, 220, 240, 255));
				Tangents.Add(FProcMeshTangent(bBack ? -Right : Right, false));
			}
			UV0.Add(FVector2D(0, 0));
			UV0.Add(FVector2D(UVMax.X, 0));
			UV0.Add(FVector2D(UVMax.X, UVMax.Y));
			UV0.Add(FVector2D(0, UVMax.Y));
			if (bBack)
			{
				AddQuad(Triangles, BaseIdx + 0, BaseIdx + 3, BaseIdx + 2, BaseIdx + 1);
			}
			else
			{
				AddQuad(Triangles, BaseIdx + 0, BaseIdx + 1, BaseIdx + 2, BaseIdx + 3);
			}
		}
	}

	if (Vertices.Num() == 0)
	{
		ProceduralMesh->ClearMeshSection(1);
		return;
	}
	ProceduralMesh->CreateMeshSection(1, Vertices, Triangles, Normals, UV0, VertexColors, Tangents, true);
	// Section 1 used to get no material and rendered with the default one.
	if (ScanMaterial)
	{
		ProceduralMesh->SetMaterial(1, ScanMaterial);
	}
}
